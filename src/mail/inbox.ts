import { stableInputHash, type ModelRouter, type ModelRequest } from "@/ai/model-router";
import { classifyFixture, fixtures, type Intent } from "./sandbox";
import { MailError, type Cursor, type MailProvider, type Envelope } from "./provider";

export function classify(text: string): Intent {
  const line=text.normalize("NFKC").toLowerCase().replaceAll("’","'").replace(/\s+/g," ").trim();
  if (/complaint|data protection|privacy|\bgdpr\b/.test(line)) return "complaint";
  if (/\bstop\b|opt[ -]?out|take (us|me) off|no (more|further)|remove (our|my)|don'?t (email|send|message)|do not (email|send|message)/.test(line)) return "unsubscribe";
  if (/undeliverable|delivery status notification|mailbox unavailable/.test(line)) return "bounce";
  return classifyFixture(line);
}

// Hold the mailbox for the whole sync. A partial page or unsupported message
// leaves it held. The store commits stop + suppression + event atomically,
// keyed by mailbox and message. Only a complete page advances the cursor.
export interface SyncStore {
  hold(cursor: Cursor): Promise<void>;
  known(thread: string): Promise<boolean>;
  ingest(ref: Envelope, sender: string, intent: Intent, text: string): Promise<void>;
  advance(expected: Cursor, next: Cursor): Promise<void>;
}
export async function syncPage(provider: MailProvider, store: SyncStore, cursor: Cursor, deadline: number) {
  await store.hold(cursor);
  const check = () => { if (deadline-Date.now()<9000) throw new MailError("unavailable"); };
  check();
  await provider.profile();
  check();
  const {added,next}=await provider.changes(cursor);
  for(const ref of added) {
    if(!await store.known(ref.thread)) continue;
    check();
    const mail=await provider.read(ref);
    if(!mail.outgoing) await store.ingest(ref,mail.sender,classify(mail.text),mail.text);
  }
  await store.advance(cursor,next);
  return next;
}

const scripts = {
  pricing:"Thanks for asking. What would you like included? I can then put together a price for the work you need.",
  positive:"Thanks for getting back to me. Would you prefer the details by email or a quick call?",
  question:"Thanks for your message. Which part would you like me to go through first?",
  ambiguous:"Thanks for getting back to me. Would it help if I explained the options by email?",
};
class LocalReplySelector implements ModelRouter {
  async complete<T>({input}: ModelRequest) {
    return {output:input as T,inputHash:stableInputHash(input),provider:"local",model:"reply-selector/v1"};
  }
}
// The model selects only reviewed wording. No raw mail, contact or URLs enter the router.
export async function replySuggestion(sample: string, router: ModelRouter=new LocalReplySelector()) {
  if(!Object.values<string>(fixtures).includes(sample)) return null;
  const intent=classify(sample);
  if(!Object.hasOwn(scripts,intent)) return null;
  const r=await router.complete<unknown>({workflow:"owner-reply",schemaName:"reply-selector/v1",input:intent});
  if(r.inputHash!==stableInputHash(intent)||r.output!==intent) return null;
  return scripts[intent as keyof typeof scripts];
}
