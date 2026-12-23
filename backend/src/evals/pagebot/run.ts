/**
 * PageBot eval runner: plays the conversations in cases.ts against the REAL Gemini, through the same
 * runAiTurn the Messenger webhook and playground use, and prints a pass rate per case.
 *
 *   npm run eval:pagebot                    all cases, once (~32 Gemini requests)
 *   npm run eval:pagebot -- orders          one group (language | facts | handoff | orders | cancel | change | offtopic)
 *   npm run eval:pagebot -- order-two-items one case by id (several names allowed)
 *   npm run eval:pagebot -- --repeat 3      run each case 3 times, for flaky behaviour
 *   npm run eval:pagebot -- --list          list cases and request counts, call nothing
 *   npm run eval:pagebot -- --delay 2000    pause between requests in ms (default 4000)
 *
 * Uses PAGEBOT_EVAL_GEMINI_API_KEY if set (a key from a separate Google project keeps evals off
 * the live bot's free quota), else GEMINI_API_KEY. Data goes to a throwaway database
 * (PAGEBOT_EVAL_MONGODB_URI, default: the MONGODB_URI server with database "pagebot_eval"), which is
 * dropped at the end. A JSON report is written to eval-results/.
 */
import "dotenv/config";
import fs from "fs";
import path from "path";
import axios from "axios";
import mongoose from "mongoose";
import { createDemoShop } from "../../services/pagebot/demoShop";
import { runAiTurn, TurnResult } from "../../services/pagebot/botEngine";
import { AiOrder, ChatTurn } from "../../services/pagebot/aiResponder";
import { PagebotOrder } from "../../models/pagebotOrderModel";
import { CASES, EvalCase, totalTurns } from "./cases";
import { isSystemMessage, TurnContext } from "./checks";

type RunRecord = {
  caseId: string;
  run: number;
  passed: boolean;
  error?: string;
  failures: { turn: number; check: string; reason: string }[];
  transcript: { customer: string; bot: string[]; handoff: boolean; order?: string }[];
};

function parseArgs(argv: string[]) {
  const opts = { filters: [] as string[], repeat: 1, delay: 4000, list: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === "--repeat") opts.repeat = Math.max(1, Number(argv[++i]) || 1);
    else if (a === "--delay") opts.delay = Math.max(0, Number(argv[++i]) || 0);
    else if (a === "--list") opts.list = true;
    else if (a.startsWith("--")) throw new Error(`Unknown option ${a}`);
    else opts.filters.push(a);
  }
  return opts;
}

function evalDbUri(): string {
  if (process.env.PAGEBOT_EVAL_MONGODB_URI) return process.env.PAGEBOT_EVAL_MONGODB_URI;
  const base = process.env.MONGODB_URI;
  if (!base) throw new Error("Set MONGODB_URI or PAGEBOT_EVAL_MONGODB_URI");
  const url = new URL(base);
  url.pathname = "/pagebot_eval";
  return url.toString();
}

const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));

let geminiRequests = 0;
axios.interceptors.request.use((config) => {
  if (String(config.url).includes("generativelanguage.googleapis.com")) geminiRequests++;
  return config;
});

async function runCase(c: EvalCase, run: number, delay: number): Promise<RunRecord> {
  const record: RunRecord = { caseId: c.id, run, passed: true, failures: [], transcript: [] };
  // A fresh demo shop (full stock, no orders) for every run; replaces the previous one
  const shop = await createDemoShop("000000000000000000000e7a");
  const history: ChatTurn[] = [];
  let pendingOrder: AiOrder | null = null;
  let pendingCancel: string | null = null;
  const orderIds: string[] = [];
  let offTopicStrikes = 0;

  try {
    for (let t = 0; t < c.turns.length; t++) {
      const turn = c.turns[t];
      if (t > 0 || run > 1) await sleep(delay);
      history.push({ role: "customer", text: turn.customer });
      const result: TurnResult = await runAiTurn(shop, history, {
        source: "playground",
        pendingOrder,
        pendingCancel,
        orderIds,
        offTopicStrikes,
      });
      offTopicStrikes = result.offTopicStrikes;
      pendingOrder = result.pendingOrder;
      pendingCancel = result.pendingCancel;
      if (result.order && !orderIds.includes(String(result.order._id))) orderIds.push(String(result.order._id));
      for (const m of result.messages) history.push({ role: "bot", text: m });

      const orders = await PagebotOrder.find({ shopId: shop._id });
      const ctx: TurnContext = {
        result,
        all: result.messages.join("\n"),
        ai: result.messages.filter((m) => !isSystemMessage(m)).join("\n").normalize("NFC"),
        orders,
      };
      record.transcript.push({ customer: turn.customer, bot: result.messages, handoff: result.handoff, order: result.order?.code });
      for (const check of turn.checks || []) {
        const reason = check.run(ctx);
        if (reason) record.failures.push({ turn: t + 1, check: check.name, reason });
      }
    }
  } catch (error: any) {
    record.error = error?.response?.data?.error?.message || error?.message || String(error);
  }
  record.passed = !record.error && record.failures.length === 0;
  return record;
}

function printTranscript(r: RunRecord) {
  for (const t of r.transcript) {
    console.log(`      > ${t.customer}`);
    for (const m of t.bot) console.log(`      < ${m.replace(/\n/g, "\n        ")}`);
    if (t.handoff) console.log("        [handoff]");
    if (t.order) console.log(`        [order ${t.order} saved]`);
  }
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const cases = opts.filters.length
    ? CASES.filter((c) => opts.filters.some((f) => c.id === f || c.group === f))
    : CASES;
  if (!cases.length) throw new Error(`No case matches: ${opts.filters.join(", ")}`);
  const requests = totalTurns(cases) * opts.repeat;

  if (opts.list) {
    for (const c of CASES) console.log(`${c.group.padEnd(9)} ${c.id.padEnd(28)} ${c.turns.length} req  ${c.about}`);
    console.log(`\n${CASES.length} cases, ${totalTurns(CASES)} Gemini requests for a full run.`);
    return;
  }

  if (process.env.PAGEBOT_EVAL_GEMINI_API_KEY) process.env.GEMINI_API_KEY = process.env.PAGEBOT_EVAL_GEMINI_API_KEY;
  if (!process.env.GEMINI_API_KEY) throw new Error("Set GEMINI_API_KEY or PAGEBOT_EVAL_GEMINI_API_KEY");

  const uri = evalDbUri();
  const dbName = new URL(uri).pathname.replace(/^\//, "");
  if (!dbName.startsWith("pagebot_eval")) throw new Error(`Refusing to use database "${dbName}": its name must start with pagebot_eval`);

  console.log(
    `PageBot eval: ${cases.length} case(s) × ${opts.repeat} run(s) ≈ ${requests} Gemini requests (more if Gemini is busy and we retry).` +
      `\nKey: ${process.env.PAGEBOT_EVAL_GEMINI_API_KEY ? "PAGEBOT_EVAL_GEMINI_API_KEY" : "GEMINI_API_KEY"}, pause ${opts.delay} ms between requests, database ${dbName}.\n`
  );

  await mongoose.connect(uri);
  const records: RunRecord[] = [];
  const started = Date.now();
  try {
    for (const c of cases) {
      const runs: RunRecord[] = [];
      for (let run = 1; run <= opts.repeat; run++) {
        if (records.length) await sleep(opts.delay);
        runs.push(await runCase(c, run, opts.delay));
      }
      records.push(...runs);
      const passed = runs.filter((r) => r.passed).length;
      console.log(`${passed === runs.length ? "PASS" : "FAIL"}  ${c.id.padEnd(28)} ${passed}/${runs.length}  ${c.about}`);
      for (const r of runs.filter((x) => !x.passed)) {
        console.log(`    run ${r.run}:`);
        if (r.error) console.log(`      error: ${r.error}`);
        for (const f of r.failures) console.log(`      turn ${f.turn} ✗ ${f.check}: ${f.reason}`);
        printTranscript(r);
      }
    }
  } finally {
    await mongoose.connection.dropDatabase().catch(() => {});
    await mongoose.disconnect();
  }

  const passedRuns = records.filter((r) => r.passed).length;
  const fullyPassing = cases.filter((c) => records.filter((r) => r.caseId === c.id).every((r) => r.passed)).length;
  console.log(
    `\n${fullyPassing}/${cases.length} cases passed every run; ${passedRuns}/${records.length} runs passed overall.` +
      `\n${geminiRequests} Gemini requests made, ${Math.round((Date.now() - started) / 1000)} s.`
  );

  const dir = path.join(__dirname, "../../../eval-results");
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, `pagebot-${new Date().toISOString().replace(/[:.]/g, "-")}.json`);
  fs.writeFileSync(
    file,
    JSON.stringify({ at: new Date().toISOString(), model: process.env.PAGEBOT_GEMINI_MODEL || "gemini-flash-lite-latest", opts, geminiRequests, records }, null, 2)
  );
  console.log(`Report: ${path.relative(process.cwd(), file)}`);
  process.exitCode = passedRuns === records.length ? 0 : 1;
}

main().catch((error) => {
  console.error(error?.message || error);
  process.exit(2);
});
