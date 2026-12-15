import { modelOptions, prop, getModelForClass } from "@typegoose/typegoose";

// One row per Paddle transaction we have credited. The unique id makes crediting
// idempotent: Paddle resends webhooks, and can send several events for one purchase.
@modelOptions({ schemaOptions: { timestamps: true } })
export class PaddlePayment {
  @prop({ required: true, unique: true })
  public transactionId!: string;

  @prop({ required: true })
  public user!: string;

  @prop()
  public appName?: string;

  // Dub seconds this purchase added (0 for other apps)
  @prop({ default: 0 })
  public secondsCredited!: number;

  // What the buyer paid, in the currency's smallest unit (e.g. cents), when Paddle sent it.
  // A partial refund takes back the same share of the seconds.
  @prop()
  public amountPaid?: number;

  // Seconds taken back by refunds and chargebacks so far (never more than secondsCredited)
  @prop({ default: 0 })
  public secondsTakenBack!: number;
}

export const PaddlePaymentModel = getModelForClass(PaddlePayment);

// One row per Paddle adjustment (refund, credit, chargeback, or its reversal) we have applied,
// so a resent event never takes seconds back twice.
@modelOptions({ schemaOptions: { timestamps: true } })
export class PaddleAdjustment {
  @prop({ required: true, unique: true })
  public adjustmentId!: string;

  @prop({ required: true })
  public transactionId!: string;

  @prop({ required: true })
  public action!: string;

  // Seconds taken back (refund/credit/chargeback) or given back (a reversal)
  @prop({ default: 0 })
  public seconds!: number;

  // A later reversal undid this chargeback or credit and gave its seconds back
  @prop({ default: false })
  public reversed!: boolean;
}

export const PaddleAdjustmentModel = getModelForClass(PaddleAdjustment);
