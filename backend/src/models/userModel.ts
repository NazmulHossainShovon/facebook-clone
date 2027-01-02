import { modelOptions, prop, getModelForClass } from "@typegoose/typegoose";
import {
  DEFAULT_SECONDS_LEFT,
  DEFAULT_CHARTS_LIMIT,
  DEFAULT_DPS_CALC_LIMIT,
  DEFAULT_TIME_OFF_TIER,
} from "../constants/userConstants";

@modelOptions({ schemaOptions: { timestamps: true } })
export class User {
  public _id?: string;
  @prop({ required: true, unique: true })
  public name!: string;
  @prop({ required: true, unique: true })
  public email!: string;
  @prop({ required: false })
  public password?: string;
  @prop({ unique: true, sparse: true })
  public apiKey?: string;
  @prop()
  public profileImage?: string;
  @prop()
  public googleId?: string;
  @prop({ default: "local" })
  public authProvider?: string;
  /** A forgot-password link's token, scrambled (sha256): the link itself is only in the email. */
  @prop({ select: false })
  public passwordResetTokenHash?: string;
  /** When that link stops working (30 minutes after it was sent). */
  @prop({ select: false })
  public passwordResetExpires?: Date;
  /** Raised by "log out on all devices": logins made before it stop working (G23). */
  @prop({ default: 0 })
  public tokenVersion?: number;
  @prop()
  public receivedFriendReqs!: string[];
  @prop()
  public sentFriendReqs!: string[];
  @prop()
  public friends!: string[];

  // Paddle payment fields
  @prop({ default: DEFAULT_SECONDS_LEFT })
  public secondsLeft?: number;

  @prop({ default: DEFAULT_CHARTS_LIMIT })
  public remainingChartsLimit?: number;

  @prop({ default: DEFAULT_DPS_CALC_LIMIT })
  public remainingDpsCalcLimit?: number;

  @prop({ default: DEFAULT_TIME_OFF_TIER })
  public timeOffAppTier?: number;
}

export const UserModel = getModelForClass(User);
