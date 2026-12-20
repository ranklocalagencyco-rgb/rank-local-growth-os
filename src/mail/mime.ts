import "server-only";
import { z } from "zod";
import { MailError } from "./provider";

const part=z.object({
  mimeType:z.string(), filename:z.string().optional(),
  headers:z.array(z.object({name:z.string(),value:z.string()})).optional(),
  body:z.object({data:z.string().optional(),attachmentId:z.string().optional()}).optional(),
  parts:z.array(z.unknown()).max(32).optional(),
});

// Never render HTML, download attachments or interpret attached messages as replies.
// Unsupported structures keep the caller's sync hold in place.
export function plainBody(input:unknown) {
  const texts:string[]=[];
  let count=0;
  function visit(value:unknown,depth:number) {
    const p=part.safeParse(value);
    if (!p.success || ++count>48 || depth>6) throw new MailError("invalid");
    const {mimeType,headers,filename,parts,body}=p.data;
    if (filename || body?.attachmentId ||
        headers?.some(h=>h.name.toLowerCase()==="content-disposition" && /^\s*attachment/i.test(h.value))) return;
    if (["multipart/alternative","multipart/mixed","multipart/related"].includes(mimeType)) {
      if (!parts?.length) throw new MailError("invalid");
      for(const child of parts) visit(child,depth+1);
    } else if (mimeType==="text/plain") {
      const encoded=body?.data;
      if (!encoded || !/^[\w-]+={0,2}$/.test(encoded)) throw new MailError("invalid");
      const bytes=Buffer.from(encoded,"base64url");
      if (bytes.toString("base64url")!==encoded.replace(/=+$/,"")) throw new MailError("invalid");
      try { texts.push(new TextDecoder("utf-8",{fatal:true}).decode(bytes)); }
      catch { throw new MailError("invalid"); }
    } else if (mimeType!=="text/html" && !mimeType.startsWith("image/")) throw new MailError("invalid");
  }
  visit(input,0);
  const text=texts.join("\n");
  if (!text.trim() || text.length>64000) throw new MailError("invalid");
  return text;
}
