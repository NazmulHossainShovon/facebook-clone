import { modelOptions, prop, getModelForClass, index } from "@typegoose/typegoose";

export type DubJobStatus = "queued" | "running" | "done" | "failed";

// One dub request. Saved in MongoDB so it survives a backend restart,
// and so the page can ask for its status and list a user's recent dubs.
@modelOptions({ schemaOptions: { timestamps: true } })
@index({ status: 1, createdAt: 1 })
@index({ user: 1, createdAt: -1 })
export class DubJob {
  public _id?: string;
  public createdAt?: Date;
  public updatedAt?: Date;

  @prop({ required: true, index: true })
  public user!: string;

  // Storage key of the uploaded video: dub-uploads/<user id>/<random>
  @prop({ required: true })
  public sourceKey!: string;

  @prop({ required: true })
  public targetLanguage!: string;

  @prop({ required: true })
  public voiceGender!: string;

  @prop({ required: true, default: "queued" })
  public status!: DubJobStatus;

  // How many times a worker has started this job (a restart mid-dub retries it)
  @prop({ default: 0 })
  public attempts!: number;

  // Seconds taken from the user for this job; refunded if it fails or is interrupted
  @prop({ default: 0 })
  public chargedSeconds!: number;

  @prop()
  public resultUrl?: string;

  @prop()
  public error?: string;

  @prop()
  public startedAt?: Date;

  // Updated every few seconds while a worker runs the job; if it stops, the worker died
  @prop()
  public heartbeatAt?: Date;

  @prop()
  public finishedAt?: Date;
}

export const DubJobModel = getModelForClass(DubJob);
