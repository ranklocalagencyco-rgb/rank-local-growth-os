// Provider-neutral boundary. No implicit transport, cron, retry or browser token.
export type Session = { access: string; refresh?: string; expires: number };
export type Cursor = { since: string; page?: string };
export type Envelope = { message: string; thread: string };
export type Letter = {
  from: string; to: string; subject: string; body: string; key: string;
  parent?: { thread: string; reference: string };
};
export interface MailProvider {
  profile(): Promise<{ address: string; history: string }>;
  draft(letter: Letter): Promise<string>;
  sendApproved(letter: Letter, claim: () => Promise<boolean>): Promise<Envelope>;
  changes(cursor: Cursor): Promise<{ added: Envelope[]; next: Cursor }>;
  read(ref: Envelope): Promise<{ text: string; sender: string; outgoing: boolean }>;
}
export class MailError extends Error {
  constructor(public code: "auth"|"invalid"|"unavailable"|"quota"|"resync"|"uncertain"|"blocked") {
    super("Mailbox " + code);
  }
  get retryable() { return this.code === "quota" || this.code === "unavailable"; }
}
