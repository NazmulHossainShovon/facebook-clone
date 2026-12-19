import { Router, Request, Response } from "express";
import { UserModel } from "../models/userModel";
import { PaddleAdjustmentModel, PaddlePaymentModel } from "../models/paddlePaymentModel";
import { Paddle } from "@paddle/paddle-node-sdk";

interface PaddleRequest extends Request {
  rawBody?: string;
}

const router = Router();

const paddle = new Paddle(process.env.PADDLE_API_KEY || "");

// Payment status check endpoint
// router.get("/payment-status", isAuth, async (req, res) => {
//   try {
//     const userId = (req as any).user._id; // From isAuth middleware

//     const user = await UserModel.findById(userId).select(
//       "isPremium paymentStatus paddleSubscriptionId"
//     );

//     if (!user) {
//       return res.status(404).json({ error: "User not found" });
//     }

//     res.json({
//       isPremium: user.isPremium,
//       paymentStatus: user.paymentStatus,
//       paddleSubscriptionId: user.paddleSubscriptionId,
//     });
//   } catch (error) {
//     console.error("Error fetching payment status:", error);
//     res.status(500).json({ error: "Server error" });
//   }
// });

// Separate webhook handler to be used directly in the main server file
export const handlePaddleWebhook = async (
  req: PaddleRequest,
  res: Response
) => {
  try {
    // The raw body is already available as a string in req.body when using express.raw
    // However, we need to ensure we're working with the string representation
    let rawBody: string;

    if (typeof req.body === "string") {
      rawBody = req.body;
    } else if (Buffer.isBuffer(req.body)) {
      rawBody = req.body.toString("utf-8");
    } else {
      rawBody = JSON.stringify(req.body);
    }

    const signature = req.headers["paddle-signature"]?.toString() || "";
    const secret = process.env.PADDLE_WEBHOOK_SECRET;

    if (!secret) {
      console.error("PADDLE_WEBHOOK_SECRET is not set");
      return res.status(400).send("Webhook secret not configured");
    }

    // Verify the webhook signature using Paddle SDK
    const eventData = await paddle.webhooks.unmarshal(
      rawBody,
      secret,
      signature
    );

    console.log(
      `Received Paddle event: ${eventData.eventType} at ${eventData.occurredAt}`
    );

    // Process before answering: if it fails, a 500 makes Paddle send the event again.
    // That's safe because crediting is idempotent (see handlePaymentSuccess).
    try {
      await processPaddleEvent(eventData);
    } catch (err) {
      console.error(`Error processing Paddle ${eventData.eventType} event:`, err);
      return res.status(500).send("Processing failed, please retry");
    }

    res.status(200).send("OK");
  } catch (err) {
    console.error("Webhook verification failed", err);
    res.status(400).send("Invalid signature");
  }
};

// Paddle webhook endpoint - this path should match the one configured in the main server
// This route is maintained in case it's needed, but the actual webhook endpoint is handled separately
router.post("/paddle/webhook", handlePaddleWebhook);

// Processes one verified Paddle event; throws if it should be retried
async function processPaddleEvent(eventData: any) {
  const eventType = eventData.eventType;

  switch (eventType) {
    case "subscription.activated":
    case "subscription.updated":
      // Handle subscription activation or update
      await handleSubscriptionUpdate(eventData);
      break;

    case "subscription.cancelled":
      // Handle subscription cancellation
      await handleSubscriptionCancellation(eventData);
      break;

    case "payment.succeeded":
      // Handle successful payment
      await handlePaymentSuccess(eventData);
      break;

    case "payment.failed":
      // Handle failed payment
      await handlePaymentFailure(eventData);
      break;
    case "transaction.completed":
      // Handle transaction completion
      await handlePaymentSuccess(eventData);
      break;

    case "adjustment.created":
    case "adjustment.updated":
      // Refunds, credits, chargebacks and their reversals
      await handleAdjustment(eventData);
      break;

    default:
      console.log(`Unhandled event type: ${eventType}`);
      break;
  }
}

// Handler for subscription updates (activation or updates)
async function handleSubscriptionUpdate(eventData: any) {
  const subscriptionId = eventData.data.id;
  const customerId = eventData.data.customerId;
  const status = eventData.data.status;

  // Find user by Paddle customer ID or subscription ID
  const user = await UserModel.findOne({
    $or: [
      { paddleCustomerId: customerId },
      { paddleSubscriptionId: subscriptionId },
    ],
  });

  if (user) {
    // Update user's subscription status
    // user.paddleSubscriptionId = subscriptionId;
    // user.isPremium = status === "active" || status === "trialing";
    // user.paymentStatus = status;
    await user.save();

    console.log(`Updated user ${user._id} subscription status: ${status}`);
  } else {
    console.warn(
      `User not found for Paddle customer ID: ${customerId} or subscription ID: ${subscriptionId}`
    );
  }
}

// Handler for subscription cancellations
async function handleSubscriptionCancellation(eventData: any) {
  const subscriptionId = eventData.data.id;

  const user = await UserModel.findOne({
    paddleSubscriptionId: subscriptionId,
  });

  if (user) {
    // Update user's subscription status
    // user.isPremium = false;
    // user.paymentStatus = "cancelled";
    await user.save();

    console.log(`Cancelled subscription for user ${user._id}`);
  }
}

// Dub seconds one purchase adds
const DUB_SECONDS_PER_PURCHASE = 15 * 60;

// What a transaction cost, in the currency's smallest unit, if the event says
const amountOf = (data: any): number | undefined => {
  const total = Number(data?.details?.totals?.total);
  return Number.isFinite(total) && total > 0 ? total : undefined;
};

// Handler for successful payments.
// Idempotent: each Paddle transaction is credited once, even if Paddle resends the event
// or sends both payment.succeeded and transaction.completed for the same purchase.
async function handlePaymentSuccess(eventData: any) {
  const customData = eventData.data?.customData;
  const appName = customData?.appName;
  const userId = customData?.userId;
  const transactionId = eventData.data?.transactionId ?? eventData.data?.id;
  const amountPaid = amountOf(eventData.data);

  if (!transactionId) {
    console.warn(`Paddle ${eventData.eventType} event has no transaction id; not credited`);
    return;
  }
  const user = await UserModel.findById(userId).catch(() => null);
  if (!user) {
    console.warn(`User not found for ID: ${userId}`);
    return;
  }

  // File the "receipt" first: a duplicate key error means this transaction was already credited
  try {
    await PaddlePaymentModel.create({
      transactionId,
      user: userId,
      appName,
      secondsCredited: appName === "dub" ? DUB_SECONDS_PER_PURCHASE : 0,
      amountPaid,
    });
  } catch (error: any) {
    if (error?.code === 11000) {
      // The other event for this purchase may carry the price the first one lacked
      if (amountPaid) {
        await PaddlePaymentModel.updateOne(
          { transactionId, amountPaid: { $exists: false } },
          { $set: { amountPaid } }
        );
      }
      console.log(`Paddle transaction ${transactionId} was already credited; skipping`);
      return;
    }
    throw error;
  }

  try {
    // Single atomic updates: a dub charging or refunding at the same moment can't be overwritten
    if (appName === "chart") {
      // For chart app, set remainingChartsLimit to infinity
      await UserModel.updateOne({ _id: userId }, { $set: { remainingChartsLimit: -1 } });
      console.log(`Set remaining charts limit to infinity for user ${userId} (appName: ${appName})`);
    } else if (appName === "dps-comparator") {
      // For dps-comparator app, set remainingDpsCalcLimit to infinity
      await UserModel.updateOne({ _id: userId }, { $set: { remainingDpsCalcLimit: -1 } });
      console.log(`Set remaining DPS calculation limit to infinity for user ${userId} (appName: ${appName})`);
    } else if (appName === "dub") {
      // For dub app, add 15 minutes to their secondsLeft field
      const updated = await UserModel.findOneAndUpdate(
        { _id: userId },
        { $inc: { secondsLeft: DUB_SECONDS_PER_PURCHASE } },
        { new: true }
      );
      console.log(
        `Added 15 minutes to user ${userId}, new total: ${updated?.secondsLeft} seconds (transaction ${transactionId})`
      );
    } else {
      console.warn(`Unknown app name: ${appName} for user ${userId}`);
    }
  } catch (error) {
    // Not credited after all: remove the receipt so Paddle's retry can credit it
    await PaddlePaymentModel.deleteOne({ transactionId }).catch(() => undefined);
    throw error;
  }
}

// Adjustments that give the buyer money back, and the reversals that undo them
const TAKE_BACK_ACTIONS = new Set(["refund", "credit", "chargeback"]);
const REVERSES: Record<string, string> = { chargeback_reverse: "chargeback", credit_reverse: "credit" };

/** Takes back a purchase's dub seconds for a refund: all of them, or the refunded share */
async function takeBackSeconds(transactionId: string, adjustment: any): Promise<number> {
  // Optimistic update: retried if another refund for this purchase changed it in between
  for (let attempt = 0; attempt < 5; attempt++) {
    const payment = await PaddlePaymentModel.findOne({ transactionId }).lean();
    if (!payment) return 0;
    const refunded = Number(adjustment.totals?.total);
    const partial = adjustment.type === "partial" && payment.amountPaid && refunded > 0;
    if (adjustment.type === "partial" && !partial) {
      console.warn(`Partial refund ${adjustment.id} but the purchase price is unknown; taking back all its seconds`);
    }
    const share = partial ? Math.min(1, refunded / payment.amountPaid!) : 1;
    // Never more than the purchase added, counting earlier partial refunds
    const seconds = Math.min(
      Math.round(payment.secondsCredited * share),
      payment.secondsCredited - payment.secondsTakenBack
    );
    if (seconds <= 0) return 0;
    const claimed = await PaddlePaymentModel.updateOne(
      { _id: payment._id, secondsTakenBack: payment.secondsTakenBack },
      { $inc: { secondsTakenBack: seconds } }
    );
    if (claimed.modifiedCount === 0) continue;
    try {
      // May leave the balance below 0 if the seconds were already used; they can't dub until they buy more
      await UserModel.updateOne({ _id: payment.user }, { $inc: { secondsLeft: -seconds } });
    } catch (error) {
      await PaddlePaymentModel.updateOne({ _id: payment._id }, { $inc: { secondsTakenBack: -seconds } });
      throw error;
    }
    return seconds;
  }
  throw new Error(`Could not update purchase ${transactionId} for adjustment ${adjustment.id}`);
}

/** Gives back the seconds an earlier chargeback or credit took, when it is reversed */
async function giveBackSeconds(transactionId: string, adjustment: any): Promise<number> {
  const original = await PaddleAdjustmentModel.findOneAndUpdate(
    { transactionId, action: REVERSES[adjustment.action], reversed: { $ne: true } },
    { $set: { reversed: true } },
    { sort: { createdAt: 1 } }
  );
  if (!original || original.seconds <= 0) return 0;
  const payment = await PaddlePaymentModel.findOne({ transactionId });
  let paymentUpdated = false;
  try {
    await PaddlePaymentModel.updateOne({ transactionId }, { $inc: { secondsTakenBack: -original.seconds } });
    paymentUpdated = true;
    await UserModel.updateOne({ _id: payment!.user }, { $inc: { secondsLeft: original.seconds } });
  } catch (error) {
    // Undo what was done, so Paddle's retry starts clean
    if (paymentUpdated) {
      await PaddlePaymentModel.updateOne({ transactionId }, { $inc: { secondsTakenBack: original.seconds } });
    }
    await PaddleAdjustmentModel.updateOne({ _id: original._id }, { $set: { reversed: false } });
    throw error;
  }
  return original.seconds;
}

// Handler for refunds, credits, chargebacks and their reversals (dub purchases only).
// Acts once per adjustment, and only once Paddle has approved it.
async function handleAdjustment(eventData: any) {
  const adjustment = eventData.data;
  const { id: adjustmentId, action, status, transactionId } = adjustment ?? {};
  const takeBack = TAKE_BACK_ACTIONS.has(action);
  if (!takeBack && !REVERSES[action]) {
    console.log(`Paddle adjustment ${adjustmentId} (${action}) needs no change`);
    return;
  }
  if (status !== "approved") {
    // Refunds start as pending_approval; Paddle sends adjustment.updated when approved
    console.log(`Paddle adjustment ${adjustmentId} (${action}) is ${status}; nothing to do yet`);
    return;
  }
  const payment = await PaddlePaymentModel.findOne({ transactionId });
  if (!payment) {
    console.warn(`Paddle adjustment ${adjustmentId}: transaction ${transactionId} was never credited; nothing to take back`);
    return;
  }
  if (!payment.secondsCredited) {
    console.warn(`Paddle adjustment ${adjustmentId} (${action}) is for a ${payment.appName} purchase; not handled`);
    return;
  }

  // File the receipt first, so a resent event changes nothing
  try {
    await PaddleAdjustmentModel.create({ adjustmentId, transactionId, action });
  } catch (error: any) {
    if (error?.code === 11000) {
      console.log(`Paddle adjustment ${adjustmentId} was already applied; skipping`);
      return;
    }
    throw error;
  }
  try {
    const seconds = takeBack
      ? await takeBackSeconds(transactionId, adjustment)
      : await giveBackSeconds(transactionId, adjustment);
    await PaddleAdjustmentModel.updateOne({ adjustmentId }, { $set: { seconds } });
    console.log(
      `Paddle ${action} ${adjustmentId}: ${takeBack ? "took back" : "gave back"} ${seconds}s for user ${payment.user} (transaction ${transactionId})`
    );
  } catch (error) {
    // Not applied after all: remove the receipt so Paddle's retry can apply it
    await PaddleAdjustmentModel.deleteOne({ adjustmentId }).catch(() => undefined);
    throw error;
  }
}

// Handler for failed payments
async function handlePaymentFailure(eventData: any) {
  const transactionId = eventData.data.id;
  const customerId = eventData.data.customerId;

  const user = await UserModel.findOne({ paddleCustomerId: customerId });

  if (user) {
    // user.paymentStatus = "failed";
    await user.save();

    console.log(
      `Payment failed for user ${user._id}, transaction: ${transactionId}`
    );
  }
}

export default router;
