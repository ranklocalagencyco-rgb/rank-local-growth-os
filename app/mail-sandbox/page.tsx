import Link from "next/link";
import { notFound } from "next/navigation";

import { mailbox, mailEnabled, outcomes } from "@/data/mail-writes";
import { fixtures, followUp, hardStop, reviewChoices, stopsSequence } from "@/mail/sandbox";
import { FormSubmit } from "@/ui/form-submit";
import { simulate } from "./actions";

type Entry = NonNullable<Awaited<ReturnType<typeof mailbox>>>[number];

function Inputs({ entry, kind }: { entry: Entry; kind: "reply" | "review" | "follow" | "stop" }) {
  return <>
    <input type="hidden" name="kind" value={kind} />
    <input type="hidden" name="prospectId" value={entry.prospect_id} />
    <input type="hidden" name="draftId" value={entry.draft_id} />
    <input type="hidden" name="parentId" value={entry.id} />
  </>;
}

function Thread({ first, events }: { first: Entry; events: Entry[] }) {
  const stopped = events.some(e => stopsSequence(e.kind, e.intent));
  const follow = events.find(e => e.kind === "follow");
  const latest = events.filter(e => e.kind === "reply" && e.intent !== "system").at(-1);
  const canOpen = latest && latest.intent !== "negative" && latest.intent !== "later"
    && !events.some(e => hardStop(e.intent) || e.kind === "stop");
  const choices = Object.entries(fixtures).filter(([key]) => !events.some(e => e.event_key === "reply:" + key));
  const objection = events.some(e => e.intent === "complaint" || e.intent === "unsubscribe");
  return <section id={"thread-" + first.draft_id} className="panel detail-card mail-thread">
    <h2><Link className="primary-link" href={"/prospects/" + first.prospect_id}>Thread {first.draft_id.slice(0, 8)} · View prospect</Link></h2>
    <p>{objection ? "Suppressed" : stopped ? "Follow-ups stopped" : follow ? "Sequence finished" : "Awaiting a manual decision"}</p>
    {events.some(e => e.intent === "complaint") && <p role="alert">Privacy complaint. Escalate for human review.</p>}
    <ol>{events.map(event => {
      const reviews = events.filter(e => e.kind === "review" && e.parent_id === event.id);
      const review = reviews.find(e => e.intent === "complaint") ?? reviews.find(e => e.intent === "unsubscribe")
        ?? reviews.find(e => e.intent === "bounce") ?? reviews[0];
      const sample = fixtures[event.event_key.slice(6) as keyof typeof fixtures];
      return <li key={event.id}>
        <time>{new Date(event.created_at).toISOString().replace("T", " ").slice(0, 19)} UTC</time>
        {event.kind === "reply" ? <>
          <p>{sample}</p>
          <strong>{event.intent}{review ? " → " + review.intent + " (reviewed)" : ""}</strong>
          {review?.intent === "positive" && canOpen && event === latest &&
            <p><Link className="primary-link" href={"/pipeline#p-" + first.prospect_id}>Review opportunity →</Link></p>}
          {!hardStop(review?.intent ?? event.intent) && <form action={simulate}>
            <Inputs entry={event} kind="review" />
            <label>Owner decision
              <select name="intent" required defaultValue={review || event.intent === "system" ? "" : event.intent ?? ""}>
                <option value="" disabled>Choose a correction</option>
                {reviewChoices.filter(value => !review || hardStop(value)).map(value => <option key={value} value={value}>{value}</option>)}
              </select>
            </label>
            <FormSubmit label={stopped ? "Save review" : "Confirm and stop follow-ups"} pendingLabel="Saving…" />
          </form>}
        </> : <p>{event.kind === "stop" ? "Stopped manually" : event.kind === "review" ? "Owner decision · " + event.intent :
          event.kind === "first" ? "First message simulated" : "Follow-up simulated"}</p>}
      </li>;
    })}</ol>
    {choices.length > 0 && <form action={simulate}>
      <Inputs entry={follow ?? first} kind="reply" />
      <label>Fictional response
        <select name="fixture" defaultValue="" required>
          <option value="" disabled>Choose a response</option>
          {choices.map(([k, text]) => <option value={k} key={k}>{text}</option>)}
        </select>
      </label>
      <FormSubmit label="Record response" pendingLabel="Recording…" />
    </form>}
    {!stopped && !follow && <>
      <p>Optional follow-up · {followUp}</p>
      <form action={simulate}><Inputs kind="follow" entry={first} /><FormSubmit label="Approve simulated follow-up" pendingLabel="Checking…" /></form>
      <form action={simulate}><Inputs kind="stop" entry={first} /><button className="button" type="submit">Stop follow-ups</button></form>
    </>}
  </section>;
}

export default async function SandboxPage({ searchParams }: { searchParams: Promise<{result?: string}> }) {
  if (!mailEnabled()) notFound();
  const events = await mailbox();
  const { result } = await searchParams;
  const message = result && Object.hasOwn(outcomes, result) ? outcomes[result as keyof typeof outcomes] : null;
  const threads = events?.filter(e => e.kind === "first").reverse().map(first => {
    const history = events.filter(e => e.draft_id === first.draft_id);
    const pending = history.some(e => e.kind === "reply" && e.intent === "positive" && !history.some(r => r.kind === "review" && r.parent_id === e.id))
      && !history.some(e => hardStop(e.intent));
    return { first, history, pending };
  });
  return <main className="page-shell">
    <Link className="back-link" href="/prospects">← Prospects</Link>
    <div className="page-heading"><div><div className="eyebrow">Local simulation · Sending disabled</div>
      <h1>Test inbox</h1>
      <p><Link className="primary-link" href="/pipeline">Open meeting pipeline →</Link></p>
      <p>Only fictional responses are available. Opt-outs and complaints suppress matching records in this test workspace.</p>
    </div></div>
    {message && <div className="notice" role="status">{message}</div>}
    {!threads ? <p role="alert">The complete log is unavailable. Check the local database and fixture limit.</p> :
      !threads.length ? <p>Open an internally approved fictional draft to simulate its first message.</p> :
      [true, false].map(priority => {
        const group = threads.filter(t => t.pending === priority);
        return group.length ? <div className="mail-group" key={String(priority)}>
          <h2>{priority ? "Positive replies awaiting review" : "Other conversations"}</h2>
          {group.map(t => <Thread key={t.first.id} first={t.first} events={t.history} />)}
        </div> : null;
      })}
  </main>;
}
