import type { ProspectRow, TodayLine } from "@a11-wild/shared";
import { Link } from "react-router";
import { Loading } from "@/components/loading";
import { AdPicture, AdVerdict, BrandLine, CHANNELS, Failure, MessageCard, OutreachTabs, outreachFlagText, STEPS, TAP, useWrite } from "@/components/outreach";
import { Card, PageHeader, Section, Step } from "@/components/page";
import { Banner, BannerTitle } from "@/components/ui/banner";
import { Button } from "@/components/ui/button";
import { api } from "@/lib/api";
import { useAttention } from "@/lib/attention";
import { useQuery } from "@/lib/query";
import { dayName, when } from "@/lib/when";

/** What the owner does today, in his order. Every message is sent by hand; the page only records it. */
export function Outreach() {
  const { value: today, error, signedOut, reload } = useQuery("outreach:today", api.outreachToday);
  const { refresh: refreshAttention } = useAttention();

  if (today === undefined) {
    return (
      <>
        <Header />
        <Loading error={error} signedOut={signedOut} onRetry={() => void reload()} />
      </>
    );
  }
  const done = () => {
    void reload();
    refreshAttention();
  };

  const limitReached = today.firstsSent >= today.daily;
  const actionSections: { title: string; lines: TodayLine[]; none: string; banner?: React.ReactNode; line: (line: TodayLine) => React.ReactNode }[] = [
    { title: "Replies that are owed an answer", lines: today.owed, none: "no reply waits for your answer", line: (line) => <Owed line={line} done={done} /> },
    { title: "Follow-ups due", lines: today.followUps, none: "no follow-up is due", line: (line) => <Message line={line} done={done} /> },
    {
      title: "New first messages",
      lines: today.firsts,
      none: "no brand is ready for a first message",
      ...(limitReached
        ? {
            banner: (
              <Banner status="info" className="mb-3">
                <BannerTitle>
                  Today's {today.daily} first messages are sent. More can go tomorrow, or raise the daily limit on{" "}
                  <Link to="/outreach/messages" className="underline underline-offset-4">
                    Messages
                  </Link>
                  .
                </BannerTitle>
              </Banner>
            ),
          }
        : {}),
      line: (line) => <Message line={line} done={done} limitReached={limitReached} />,
    },
    {
      title: "Brands that wait for your pick",
      lines: today.picks,
      none: "no brand waits for your pick",
      line: (line) => (
        <div className="flex flex-wrap items-center gap-3">
          <p className="text-body">
            {line.drafts === 1 ? "1 draft" : `${line.drafts ?? "Some"} drafts`} to choose from. You pick the one to send; the agent then makes it full size.
          </p>
          <Button asChild className={TAP}>
            <Link to={`/outreach/prospects/${line.prospect.id}`}>Pick the ad</Link>
          </Button>
        </div>
      ),
    },
    {
      title: "Ads that wait for your yes or no",
      lines: today.adsWaiting,
      none: "no ad waits for your yes or no",
      line: (line) =>
        line.ad ? (
          <div className="grid gap-4 sm:grid-cols-[16rem_1fr]">
            <AdPicture ad={line.ad} brand={line.prospect.brand} />
            <AdVerdict prospect={line.prospect} ad={line.ad} done={done} />
          </div>
        ) : null,
    },
  ];
  const openAction = actionSections.filter((section) => section.lines.length > 0);
  const places = Math.max(0, today.daily - today.firstsSent);
  const realFirsts = today.firsts.filter((line) => !line.prospect.test).length;
  const actionableFirsts = Math.min(realFirsts, places) + (today.firsts.length - realFirsts);
  const waits = today.owed.length + today.followUps.length + actionableFirsts + today.picks.length + today.adsWaiting.length;
  const rest = actionSections.filter((section) => section.lines.length === 0).map((section) => section.none);
  const referenceSections: { title: string; rows: ProspectRow[] }[] = [
    { title: "Contacted", rows: today.contacted },
    { title: "Lost", rows: today.lost },
  ].filter((section) => section.rows.length > 0);
  const navItems: { title: string; count: number; id: string }[] = [
    ...openAction.map((section, idx) => ({ title: section.title, count: section.lines.length, id: `outreach-queue-${idx}` })),
    ...referenceSections.map((section, idx) => ({ title: section.title, count: section.rows.length, id: `outreach-queue-${openAction.length + idx}` })),
  ];

  return (
    <>
      <Header />
      <Step who={waits > 0 ? "you" : "nobody"} left={`${today.firstsSent} of ${today.daily} first messages sent today`}>
        {waits > 0 ? `${waits === 1 ? "1 thing waits" : `${waits} things wait`} for you today, ${dayName(today.day)}.` : `Nothing waits for you today, ${dayName(today.day)}.`}
        {today.sendingDay ? null : <> Not a planned sending day: the next one is {dayName(today.nextSendingDay)}. You can still send today.</>}
        {waits > 0 ? null : " A brand shows here when its drafts are ready for your pick, when a message is due, or when a reply is logged."}
      </Step>
      {today.templates ? null : (
        <Banner status="info">
          <BannerTitle>
            The message text is not loaded yet. Write it on the <Link to="/outreach/messages">Messages</Link> page.
          </BannerTitle>
        </Banner>
      )}

      {navItems.length > 1 ? (
        <nav aria-label="Today's queues" className="mb-6 flex flex-wrap gap-2">
          {navItems.map((item) => (
            <a
              key={item.title}
              href={`#${item.id}`}
              className="t-interactive rounded-full border border-border bg-card px-3 py-1 text-caption text-muted-foreground hover:text-foreground"
            >
              {item.title} <span className="ml-1 font-medium text-foreground tabular-nums">{item.count}</span>
            </a>
          ))}
        </nav>
      ) : null}

      {openAction.map((section, idx) => (
        <div key={section.title} id={`outreach-queue-${idx}`}>
          <Section title={section.title} count={section.lines.length}>
            {section.banner}
            <Lines lines={section.lines} done={done}>{section.line}</Lines>
          </Section>
        </div>
      ))}
      {referenceSections.map((section, idx) => (
        <div key={section.title} id={`outreach-queue-${openAction.length + idx}`}>
          <Section title={section.title} count={section.rows.length}>
            <SummaryRows rows={section.rows} />
          </Section>
        </div>
      ))}
      {openAction.length > 0 && rest.length > 0 ? <p className="mt-10 text-body text-muted-foreground">Nothing else today: {listOf(rest)}.</p> : null}
    </>
  );
}

function SummaryRows({ rows }: { rows: ProspectRow[] }) {
  return (
    <ul className="grid gap-2">
      {rows.map((row) => (
        <li key={row.id}>
          <Card className="grid gap-1 px-4 py-3">
            <BrandLine prospect={row} />
            {row.next || row.sameContactAs ? (
              <p className="text-caption text-muted-foreground">
                {row.next ? `${STEPS[row.next.step]} is due ${dayName(row.next.due)}.` : null}
                {row.sameContactAs ? ` Same contact as ${row.sameContactAs}.` : null}
              </p>
            ) : null}
            {row.flags.duplicate || row.flags.blocked || row.flags.check || (row.staleDays !== undefined && row.staleDays >= 30) ? (
              <div className="flex flex-wrap gap-1.5">
                {row.flags.duplicate ? <span className="rounded-full border border-border px-2 py-0.5 text-caption">Possible duplicate</span> : null}
                {row.flags.blocked ? <span className="rounded-full border border-border px-2 py-0.5 text-caption">Do not send</span> : null}
                {row.flags.check ? <span className="rounded-full border border-border px-2 py-0.5 text-caption">Check how to reach it</span> : null}
                {row.staleDays !== undefined && row.staleDays >= 30 ? <span className="rounded-full border border-border px-2 py-0.5 text-caption">Tired ads</span> : null}
              </div>
            ) : null}
          </Card>
        </li>
      ))}
    </ul>
  );
}

/** "a, b and c": the parts of a sentence that names each empty group once. */
const listOf = (parts: string[]): string => (parts.length < 2 ? parts.join("") : `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}`);

function Header() {
  return (
    <>
      <PageHeader title="Outreach" lead="Your day: the answers you owe, the follow-ups that are due and the new first messages, each sent by you." />
      <OutreachTabs />
    </>
  );
}

function Lines({ lines, done, children }: { lines: TodayLine[]; done: () => void; children: (line: TodayLine) => React.ReactNode }) {
  return (
    <ul className="grid gap-3">
      {lines.map((line) => (
        <li key={line.prospect.id}>
          <Card className="grid gap-4">
            <BrandLine prospect={line.prospect} />
            {line.routeCheck ? <RouteCheck line={line} done={done} /> : null}
            {children(line)}
          </Card>
        </li>
      ))}
    </ul>
  );
}

function RouteCheck({ line, done }: { line: TodayLine; done: () => void }) {
  const { write, busy, error } = useWrite(line.prospect.id, done);
  const target = line.routeCheckTo ?? line.sendTo;
  const channel = target ? CHANNELS[target.channel] : "WhatsApp";
  const recipient = target?.direct && target.person ? `${target.person}${target.title ? `, ${target.title}` : ""}` : "the brand";
  const address = target ? (target.channel === "whatsapp" && /^\d+$/.test(target.to) ? `+${target.to}` : target.to) : undefined;
  return (
    <div className="grid gap-2">
      <p className="text-body">The best contact changed. Now: {channel} to {recipient}{address ? ` (${address})` : ""}.</p>
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          variant="secondary"
          className={TAP}
          disabled={busy !== undefined}
          loading={busy === "route"}
          onClick={() => write({ action: "route" })}
        >
          Use it
        </Button>
      </div>
      <Failure error={error} />
    </div>
  );
}

function Message({ line, done, limitReached }: { line: TodayLine; done: () => void; limitReached?: boolean }) {
  if (line.step === undefined || !line.messages) return <p className="text-caption text-muted-foreground">The message text is not loaded yet.</p>;
  return <MessageLine line={line} done={done} limitReached={limitReached} />;
}

function MessageLine({ line, done, limitReached }: { line: TodayLine; done: () => void; limitReached?: boolean }) {
  const checkOpen = line.prospect.flags.check && line.step === 0;
  const dailyBlocked = Boolean(limitReached && line.step === 0 && !line.prospect.test);
  const sendTo = line.sendTo;
  const person = sendTo?.person ?? (line.step === 0 && sendTo && !sendTo.direct ? line.prospect.person : undefined);
  const who = sendTo
    ? person
      ? `To ${person}${sendTo.title ? `, ${sendTo.title},` : ""} on ${CHANNELS[sendTo.channel]}`
      : line.step !== 0
        ? `To the brand on ${CHANNELS[sendTo.channel]}`
        : sendTo.channel === "email"
          ? "To the brand's general inbox"
          : `To the brand on ${CHANNELS[sendTo.channel]}`
    : undefined;
  return (
    <div className="grid gap-3">
      {who ? <p className="text-body">{who}</p> : null}
      {line.prospect.staleDays !== undefined && line.prospect.staleDays >= 30 ? (
        <p className="text-body">Their newest ad is {line.prospect.staleDays} days old.</p>
      ) : null}
      {line.flags?.some((flag) => flag.kind === "duplicate") ? <p className="text-body">Might be the same business as another brand. Look before you send.</p> : null}
      {line.flags?.filter((flag) => flag.kind === "blocked").map((flag) => <p key={flag.text} className="text-body">Do not use: {outreachFlagText(flag.text)}</p>)}
      <MessageCard prospect={sendTo ? { ...line.prospect, channel: sendTo.channel } : line.prospect} ad={line.ad} step={line.step!} messages={line.messages!} done={done} sendTo={sendTo} disabled={checkOpen || dailyBlocked} />
    </div>
  );
}

/** A reply the owner has not answered yet. His answer is his own text; he marks it when it is sent. */
function Owed({ line, done }: { line: TodayLine; done: () => void }) {
  const { write, busy, error } = useWrite(line.prospect.id, done);
  return (
    <div className="grid gap-3">
      {line.reply ? (
        <p className="text-body">
          <span className="text-caption text-muted-foreground">Replied {when(line.reply.at)}</span>
          {line.reply.text ? <span className="mt-1 block break-words whitespace-pre-wrap">{line.reply.text}</span> : null}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="button" className={TAP} loading={busy === "answered"} onClick={() => write({ action: "answered" })}>
          I answered
        </Button>
        <Button asChild variant="secondary" className={TAP}>
          <Link to={`/outreach/prospects/${line.prospect.id}`}>Open the brand</Link>
        </Button>
      </div>
      <Failure error={error} />
    </div>
  );
}
