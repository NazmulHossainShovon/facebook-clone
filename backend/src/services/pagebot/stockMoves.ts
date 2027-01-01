import mongoose from "mongoose";
import { PagebotProduct } from "../../models/pagebotProductModel";
import { PagebotOrder } from "../../models/pagebotOrderModel";
import { IPagebotStockMove, PagebotStockMove } from "../../models/pagebotStockMoveModel";

/*
 * Crash-safe stock for orders, without database transactions (G21).
 *
 * Every order stock change is a "move": a record saying which pieces go where, written first.
 * Each line of it changes one product in ONE database step that also leaves a mark
 * ({ move, line }) on the product, and only when that mark isn't there yet. So a line is never
 * applied twice, and after a crash we can see which lines were applied.
 *
 * The order commits to a move by listing it in its stockMoves, in the same step that saves the
 * order (placing it, changing it, cancelling it). Then:
 *   - committed: the move must be finished (give-backs applied, marks tidied);
 *   - not committed: the move is undone (its taken pieces go back).
 * A process that dies in between leaves the move open; repairStockMoves settles it later.
 * Give-backs are only applied after the commit, so undoing only ever returns taken pieces.
 */

export type MoveLine = { productId: mongoose.Types.ObjectId | string; size?: string; color?: string; change: number };

const variantOf = (size?: string, color?: string) => ({ size: size || "", color: color || "" });
const markOf = (move: IPagebotStockMove, line: number) => ({ move: move._id, line });

/** Takes (change < 0) or gives back (change > 0) one line, once. True when applied now or before. */
async function applyLine(move: IPagebotStockMove, index: number): Promise<boolean> {
  const line = move.lines[index];
  const mark = markOf(move, index);
  const base = { _id: line.productId, shopId: move.shopId, stockMarks: { $not: { $elemMatch: mark } } };
  const v = variantOf(line.size, line.color);
  const q = Math.abs(line.change);
  const sign = line.change < 0 ? -1 : 1;
  const enough = sign < 0 ? { $gte: q } : { $exists: true };
  // A product with stock per size/color: change that size/color and the total
  const variant = await PagebotProduct.updateOne(
    { ...base, variantStock: { $elemMatch: { ...v, stock: enough } } },
    { $inc: { "variantStock.$[v].stock": sign * q, stock: sign * q }, $push: { stockMarks: mark } },
    { arrayFilters: [{ "v.size": v.size, "v.color": v.color }] }
  );
  if (variant.modifiedCount) return true;
  // One stock number. A give-back whose size/color the shop removed since goes to the total.
  const plain = await PagebotProduct.updateOne(
    sign < 0
      ? { ...base, "variantStock.0": { $exists: false }, stock: { $gte: q } }
      : { ...base, variantStock: { $not: { $elemMatch: v } } },
    { $inc: { stock: sign * q }, $push: { stockMarks: mark } }
  );
  if (plain.modifiedCount) return true;
  if (sign > 0) return true; // the product is gone: nothing to give back to
  // Not enough stock, unless this line was applied already (a repeat after a crash)
  return Boolean(await PagebotProduct.exists({ _id: line.productId, stockMarks: { $elemMatch: mark } }));
}

/** Puts back the pieces one taken line took, if it was applied. */
async function reverseTake(move: IPagebotStockMove, index: number): Promise<void> {
  const line = move.lines[index];
  if (line.change >= 0) return;
  const mark = markOf(move, index);
  const v = variantOf(line.size, line.color);
  const q = -line.change;
  const applied = { _id: line.productId, shopId: move.shopId, stockMarks: { $elemMatch: mark } };
  const variant = await PagebotProduct.updateOne(
    { ...applied, variantStock: { $elemMatch: v } },
    { $inc: { "variantStock.$[v].stock": q, stock: q }, $pull: { stockMarks: mark } },
    { arrayFilters: [{ "v.size": v.size, "v.color": v.color }] }
  );
  if (!variant.modifiedCount) await PagebotProduct.updateOne(applied, { $inc: { stock: q }, $pull: { stockMarks: mark } });
}

async function clearMarks(move: IPagebotStockMove): Promise<void> {
  const ids = [...new Set(move.lines.map((l) => String(l.productId)))];
  await PagebotProduct.updateMany({ _id: { $in: ids }, "stockMarks.move": move._id }, { $pull: { stockMarks: { move: move._id } } });
}

/** Writes down a move before any stock changes. Lines that change nothing are left out. */
export async function openMove(
  shopId: mongoose.Types.ObjectId,
  orderId: mongoose.Types.ObjectId,
  lines: MoveLine[]
): Promise<IPagebotStockMove> {
  return PagebotStockMove.create({ shopId, orderId, lines: lines.filter((l) => l.change !== 0) });
}

/**
 * Applies the move's takes, in order. On the first line that is short, puts back what it took,
 * closes the move as undone and returns that line's index.
 */
export async function takeAll(move: IPagebotStockMove): Promise<{ ok: true } | { ok: false; line: number }> {
  for (let i = 0; i < move.lines.length; i++) {
    if (move.lines[i].change >= 0) continue;
    if (!(await applyLine(move, i))) {
      await undoMove(move);
      return { ok: false, line: i };
    }
  }
  return { ok: true };
}

/** Only a move still open may change stock: a finished or undone one has had its effect. */
const stillOpen = async (move: IPagebotStockMove) => Boolean(await PagebotStockMove.exists({ _id: move._id, state: "open" }));

/**
 * After the order committed: applies the give-backs, closes the move, then tidies the marks. The
 * marks go last: they are what stops a line being applied twice if this runs again after a crash.
 */
export async function finishMove(move: IPagebotStockMove): Promise<void> {
  if (await stillOpen(move)) {
    for (let i = 0; i < move.lines.length; i++) {
      if (move.lines[i].change > 0) await applyLine(move, i);
    }
    await PagebotStockMove.updateOne({ _id: move._id, state: "open" }, { state: "done", closedAt: new Date() });
  }
  await clearMarks(move);
}

/** The order did not commit: puts back every piece the move took. Safe to run again. */
export async function undoMove(move: IPagebotStockMove): Promise<void> {
  if (await stillOpen(move)) {
    // Each put-back removes its own mark in the same step, so a repeat skips it
    for (let i = 0; i < move.lines.length; i++) await reverseTake(move, i);
    await PagebotStockMove.updateOne({ _id: move._id, state: "open" }, { state: "undone", closedAt: new Date() });
  }
  await clearMarks(move);
}

const committed = async (move: IPagebotStockMove) =>
  Boolean(await PagebotOrder.exists({ _id: move.orderId, stockMoves: move._id }));

/** Finishes the move if its order committed to it, else undoes it. For error paths and the repair check. */
export async function settleMove(move: IPagebotStockMove): Promise<"done" | "undone"> {
  if (await committed(move)) {
    await finishMove(move);
    return "done";
  }
  await undoMove(move);
  return "undone";
}

/** Moves open this long were left by a process that died: normal ones close in milliseconds. */
export const STUCK_MOVE_MS = 10 * 60 * 1000;

/**
 * Settles moves a crash left open, and puts back the rule that a product with stock per size/color
 * has `stock` equal to their sum (a give-back to a removed size lands on the total). Runs at start
 * and every few minutes. Returns what it fixed.
 */
export async function repairStockMoves(olderThanMs = STUCK_MOVE_MS): Promise<{ finished: number; undone: number; resummed: number }> {
  const result = { finished: 0, undone: 0, resummed: 0 };
  const stuck = PagebotStockMove.find({ state: "open", createdAt: { $lte: new Date(Date.now() - olderThanMs) } }).cursor();
  for await (const move of stuck) {
    if ((await settleMove(move)) === "done") result.finished++;
    else result.undone++;
  }
  // Marks a crash left behind after their move closed (they change nothing, but would pile up)
  const marked = await PagebotProduct.find({ "stockMarks.0": { $exists: true } }).select("+stockMarks").limit(500);
  const moveIds = [...new Set(marked.flatMap((p) => (p.stockMarks || []).map((m) => String(m.move))))];
  const closed = await PagebotStockMove.find({ _id: { $in: moveIds }, state: { $ne: "open" } }).select("_id");
  if (closed.length) {
    await PagebotProduct.updateMany({ "stockMarks.move": { $in: closed.map((m) => m._id) } }, { $pull: { stockMarks: { move: { $in: closed.map((m) => m._id) } } } });
  }
  const drifted = await PagebotProduct.updateMany(
    { "variantStock.0": { $exists: true }, $expr: { $ne: ["$stock", { $sum: "$variantStock.stock" }] } },
    [{ $set: { stock: { $sum: "$variantStock.stock" } } }]
  );
  result.resummed = drifted.modifiedCount;
  return result;
}
