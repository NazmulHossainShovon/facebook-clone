/**
 * Accounts: change password (logged in), forgot password (emailed one-time link), and the limits
 * on wrong logins, wrong current passwords and reset requests. Emails are mocked.
 */
import request from "supertest";
import mongoose from "mongoose";
import bcrypt from "bcryptjs";

jest.mock("../utils/email", () => {
  const actual = jest.requireActual("../utils/email");
  return {
    ...actual,
    sendWelcomeEmail: jest.fn(async () => false),
    sendPasswordResetEmail: jest.fn(async () => true),
    sendUsesGoogleEmail: jest.fn(async () => true),
    sendPasswordChangedEmail: jest.fn(async () => true),
  };
});

import { app } from "../index";
import { generateToken } from "../utils";
import { UserModel } from "../models/userModel";
import * as email from "../utils/email";
import { FORGOT_PASSWORD_ANSWER, MIN_PASSWORD_LENGTH, SIGNIN_TRIES_PER_15_MIN } from "../routers/userRouter";

const mockedEmail = email as jest.Mocked<typeof email>;
const BASE_URI = process.env.TEST_MONGODB_URI || "mongodb://localhost:27017/accounts-test";

let n = 0;
/** A fresh email/password account (each test its own, so the per-email limits don't meet). */
async function makeUser(password = "old-password-1") {
  n++;
  const user = await UserModel.create({
    name: `acct-${Date.now()}-${n}`,
    email: `acct-${Date.now()}-${n}@example.com`,
    password: bcrypt.hashSync(password),
    authProvider: "local",
  });
  return { user, login: { Authorization: `Bearer ${generateToken(user as any)}` }, password };
}
const canUse = async (login: Record<string, string>) => (await request(app).get("/api/pagebot/shops").set(login)).status;
const signin = (emailAddress: string, password: string) => request(app).post("/api/users/signin").send({ email: emailAddress, password });
/** The token from the last reset email's link. */
const lastResetToken = () => {
  const link = mockedEmail.sendPasswordResetEmail.mock.calls.at(-1)![2] as string;
  return new URL(link).searchParams.get("token")!;
};

beforeAll(async () => {
  process.env.JWT_SECRET = process.env.JWT_SECRET || "test-jwt";
  process.env.PASSWORD_FORGOT_PER_IP_PER_HOUR = "1000"; // the per-network limit has its own test
  process.env.PASSWORD_RESET_PER_IP_PER_HOUR = "1000";
  const uri = new URL(BASE_URI);
  uri.pathname = "/accounts-test";
  await mongoose.connect(uri.toString());
  await mongoose.connection.db!.dropDatabase();
  await UserModel.syncIndexes();
});
afterAll(async () => {
  await mongoose.connection.db!.dropDatabase();
  await mongoose.disconnect();
});
beforeEach(() => jest.clearAllMocks());

describe("change password", () => {
  it("needs the right current password and a long enough new one", async () => {
    const { login } = await makeUser();
    const wrong = await request(app).post("/api/users/change-password").set(login).send({ currentPassword: "nope", newPassword: "new-password-1" });
    expect(wrong.status).toBe(400);
    expect(wrong.body.message).toMatch(/current password is not right/);
    const short = await request(app).post("/api/users/change-password").set(login).send({ currentPassword: "old-password-1", newPassword: "short" });
    expect(short.status).toBe(400);
    expect(short.body.message).toContain(`${MIN_PASSWORD_LENGTH} characters`);
  });

  it("saves it, logs out other devices, keeps this one, and tells the owner", async () => {
    const { user, login } = await makeUser();
    const res = await request(app).post("/api/users/change-password").set(login).send({ currentPassword: "old-password-1", newPassword: "new-password-1" });
    expect(res.status).toBe(200);
    expect(await canUse(login)).toBe(401); // the other device's (old) login
    expect(await canUse({ Authorization: `Bearer ${res.body.token}` })).toBe(200); // this device
    expect((await signin(user.email, "old-password-1")).status).toBe(401);
    expect((await signin(user.email, "new-password-1")).status).toBe(200);
    expect(mockedEmail.sendPasswordChangedEmail).toHaveBeenCalledWith(user.email, user.name);
  });

  it("a Google-only account has no password to change", async () => {
    const user = await UserModel.create({ name: `g-${Date.now()}`, email: `g-${Date.now()}@example.com`, authProvider: "google", googleId: `gid-${Date.now()}` });
    const res = await request(app)
      .post("/api/users/change-password")
      .set({ Authorization: `Bearer ${generateToken(user as any)}` })
      .send({ currentPassword: "", newPassword: "new-password-1" });
    expect(res.status).toBe(400);
    expect(res.body.message).toMatch(/Google/);
  });

  it("stops after 5 wrong current passwords", async () => {
    const { login } = await makeUser();
    for (let i = 0; i < 5; i++) {
      expect((await request(app).post("/api/users/change-password").set(login).send({ currentPassword: "nope", newPassword: "new-password-1" })).status).toBe(400);
    }
    const blocked = await request(app).post("/api/users/change-password").set(login).send({ currentPassword: "old-password-1", newPassword: "new-password-1" });
    expect(blocked.status).toBe(429);
  });
});

describe("forgot password", () => {
  it("answers the same for an unknown email and sends nothing", async () => {
    const res = await request(app).post("/api/users/forgot-password").send({ email: "nobody-here@example.com" });
    expect(res.status).toBe(200);
    expect(res.body.message).toBe(FORGOT_PASSWORD_ANSWER);
    expect(mockedEmail.sendPasswordResetEmail).not.toHaveBeenCalled();
  });

  it("a Google-only account gets told to use Google", async () => {
    const user = await UserModel.create({ name: `g2-${Date.now()}`, email: `g2-${Date.now()}@example.com`, authProvider: "google", googleId: `gid2-${Date.now()}` });
    const res = await request(app).post("/api/users/forgot-password").send({ email: user.email });
    expect(res.body.message).toBe(FORGOT_PASSWORD_ANSWER);
    expect(mockedEmail.sendUsesGoogleEmail).toHaveBeenCalledWith(user.email, user.name);
    expect(mockedEmail.sendPasswordResetEmail).not.toHaveBeenCalled();
  });

  it("the emailed link sets a new password once, and logs out every device", async () => {
    const { user, login } = await makeUser();
    await request(app).post("/api/users/forgot-password").send({ email: user.email });
    const token = lastResetToken();
    // Only a scrambled copy is kept
    const saved = await UserModel.findById(user._id).select("+passwordResetTokenHash");
    expect(saved!.passwordResetTokenHash).toBeTruthy();
    expect(saved!.passwordResetTokenHash).not.toContain(token);

    const short = await request(app).post("/api/users/reset-password").send({ token, newPassword: "short" });
    expect(short.status).toBe(400);
    const ok = await request(app).post("/api/users/reset-password").send({ token, newPassword: "reset-password-1" });
    expect(ok.status).toBe(200);
    expect(await canUse(login)).toBe(401);
    expect((await signin(user.email, "reset-password-1")).status).toBe(200);
    expect(mockedEmail.sendPasswordChangedEmail).toHaveBeenCalled();

    const again = await request(app).post("/api/users/reset-password").send({ token, newPassword: "another-pass-1" });
    expect(again.status).toBe(400);
    expect(again.body.message).toMatch(/expired or was already used/);
  });

  it("a link stops working after 30 minutes, and a made-up one never works", async () => {
    const { user } = await makeUser();
    await request(app).post("/api/users/forgot-password").send({ email: user.email });
    const token = lastResetToken();
    await UserModel.updateOne({ _id: user._id }, { passwordResetExpires: new Date(Date.now() - 1000) });
    expect((await request(app).post("/api/users/reset-password").send({ token, newPassword: "reset-password-1" })).status).toBe(400);
    expect((await request(app).post("/api/users/reset-password").send({ token: "made-up", newPassword: "reset-password-1" })).status).toBe(400);
    expect((await signin(user.email, "old-password-1")).status).toBe(200); // unchanged
  });

  it("no more than 3 emails per address an hour", async () => {
    const { user } = await makeUser();
    for (let i = 0; i < 3; i++) expect((await request(app).post("/api/users/forgot-password").send({ email: user.email })).status).toBe(200);
    expect((await request(app).post("/api/users/forgot-password").send({ email: user.email })).status).toBe(429);
    expect(mockedEmail.sendPasswordResetEmail).toHaveBeenCalledTimes(3);
  });

  it("no more than 5 requests per network an hour", async () => {
    process.env.PASSWORD_FORGOT_PER_IP_PER_HOUR = "5";
    try {
      // This file's earlier requests from this network already count; the limit is reached within 5 more
      let status = 200;
      for (let i = 0; i < 6 && status === 200; i++) {
        status = (await request(app).post("/api/users/forgot-password").send({ email: `ip-${i}-${Date.now()}@example.com` })).status;
      }
      expect(status).toBe(429);
    } finally {
      process.env.PASSWORD_FORGOT_PER_IP_PER_HOUR = "1000";
    }
  });
});

describe("login and signup rules", () => {
  it("stops after 10 wrong logins for an email; right ones don't count", async () => {
    const { user, password } = await makeUser();
    expect((await signin(user.email, password)).status).toBe(200);
    for (let i = 0; i < SIGNIN_TRIES_PER_15_MIN; i++) expect((await signin(user.email, "wrong")).status).toBe(401);
    expect((await signin(user.email, password)).status).toBe(429);
    // Another account from the same network is not blocked
    const other = await makeUser();
    expect((await signin(other.user.email, other.password)).status).toBe(200);
  });

  it("a new account needs at least 8 characters; an old short password still logs in", async () => {
    const res = await request(app).post("/api/users/signup").send({ name: `s-${Date.now()}`, email: `s-${Date.now()}@example.com`, password: "1234" });
    expect(res.status).toBe(400);
    expect(res.body.message).toContain("8 characters");
    const old = await makeUser("abcd");
    expect((await signin(old.user.email, "abcd")).status).toBe(200);
  });

  it("the reset token never leaves the server in a login or profile answer", async () => {
    const { user, password } = await makeUser();
    await request(app).post("/api/users/forgot-password").send({ email: user.email });
    const res = await signin(user.email, password);
    expect(JSON.stringify(res.body)).not.toMatch(/passwordReset/);
    const own = await request(app).get(`/api/users?name=${user.name}`).set({ Authorization: `Bearer ${res.body.token}` });
    expect(JSON.stringify(own.body)).not.toMatch(/passwordReset/);
  });
});
