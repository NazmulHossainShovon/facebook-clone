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
}

export const PaddlePaymentModel = getModelForClass(PaddlePayment);
