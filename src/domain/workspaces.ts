import type { WorkspaceUser } from "@/db/types";

export type WorkspaceContext = {
  workspaceId: string;
  userId: string;
  role: "owner";
};

export function requireWorkspaceId(expectedWorkspaceId: string, context: WorkspaceContext): string {
  if (expectedWorkspaceId !== context.workspaceId) throw new Error("Workspace access denied");
  return context.workspaceId;
}

export function isRecordId(value: unknown): value is string {
  return typeof value === "string" && /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value);
}

export function ownerContext(userId: string, workspaceId: string, member: Omit<WorkspaceUser, "created_at"> | null): WorkspaceContext | null {
  if (!isRecordId(userId) || !isRecordId(workspaceId) || !member) return null;
  if (member.user_id !== userId || member.workspace_id !== workspaceId || member.status !== "active" || member.role !== "owner") return null;
  return { workspaceId, userId, role: "owner" };
}

/** Allow only existing private page paths. Never replay inputs or include the previous query string. */
export function safeReturnPath(path: unknown): string {
  if (typeof path !== "string") return "/";
  if (path === "/operations" || path === "/pipeline" || path === "/mail-sandbox" || path === "/campaigns" || path === "/prospects") return path;
  const [root, section, id, ...suffix] = path.split("/");
  if (root !== "" || !isRecordId(id)) return "/";
  if ((section === "campaigns" || section === "prospects") && suffix.length === 0) return path;
  if (section === "audits" && suffix.length === 1 && suffix[0] === "report") return path;
  return "/";
}

export type LoginReason = "required" | "expired" | "credentials" | "denied" | "unavailable" | "signed-out" | "local-signout";

export function loginPath(reason: LoginReason, returnTo?: unknown): string {
  const query = new URLSearchParams({ reason });
  const path = safeReturnPath(returnTo);
  if (path !== "/") query.set("next", path);
  return "/login?" + query.toString();
}
