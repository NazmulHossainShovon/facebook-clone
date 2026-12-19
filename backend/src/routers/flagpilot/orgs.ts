import express from "express";
import { reportError } from "../../observability/errors";
import mongoose from "mongoose";
import { isAuth } from "../../utils";
import { UserModel } from "../../models/userModel";
import { FlagpilotOrganization } from "../../models/flagpilotOrganizationModel";
import { FlagpilotMembership } from "../../models/flagpilotMembershipModel";
import { countOwners, ensurePersonalOrg, findMembershipRole } from "../../services/flagpilotOrgService";
import { FlagpilotRole, isFlagpilotRole, roleAtLeast } from "../../services/flagpilotTenantContext";
import { isValidObjectId } from "./helpers";

/**
 * Organizations and their members (control plane). These routes work across the caller's orgs,
 * so they authorize per org from the caller's membership instead of the tenant middleware.
 */
const router = express.Router();
router.use(isAuth);

type AuthedRequest = express.Request & { user: NonNullable<express.Request["user"]> };

/** Loads the caller's role in `:orgId`, or answers 404 (non-members can't tell an org exists). */
async function callerRole(req: express.Request, res: express.Response): Promise<FlagpilotRole | null> {
  const { orgId } = req.params;
  const userId = String((req as AuthedRequest).user._id);
  const role = isValidObjectId(orgId) ? await findMembershipRole(orgId, userId) : null;
  if (!role) {
    res.status(404).json({ error: "organization not found" });
    return null;
  }
  return role;
}

function serializeMembers(
  memberships: { userId: mongoose.Types.ObjectId; role: FlagpilotRole; createdAt: Date }[],
  users: { _id: unknown; name?: string; email?: string }[]
) {
  const byId = new Map(users.map((u) => [String(u._id), u]));
  return memberships.map((m) => ({
    userId: String(m.userId),
    role: m.role,
    name: byId.get(String(m.userId))?.name ?? null,
    email: byId.get(String(m.userId))?.email ?? null,
    joinedAt: m.createdAt,
  }));
}

/** The caller's orgs (their personal org first) with their role in each. */
router.get("/", async (req, res) => {
  try {
    const user = (req as AuthedRequest).user;
    if (!isValidObjectId(String(user._id))) {
      return res.status(401).json({ error: "Invalid token" });
    }
    await ensurePersonalOrg(String(user._id), user.name);

    const memberships = await FlagpilotMembership.find({ userId: user._id }).lean();
    const orgs = await FlagpilotOrganization.find({ _id: { $in: memberships.map((m) => m.orgId) } }).lean();
    const roleByOrg = new Map(memberships.map((m) => [String(m.orgId), m.role]));

    const result = orgs
      .map((org) => ({
        _id: String(org._id),
        name: org.name,
        isPersonal: !!org.isPersonal && String(org._id) === String(user._id),
        isolationTier: org.isolationTier ?? "pool",
        role: roleByOrg.get(String(org._id)),
        createdAt: org.createdAt,
      }))
      .sort((a, b) => Number(b.isPersonal) - Number(a.isPersonal) || a.name.localeCompare(b.name));
    return res.json(result);
  } catch (err) {
    reportError(err);
    return res.status(500).json({ error: "failed to fetch organizations" });
  }
});

/** Creates a shared org with the caller as its owner. */
router.post("/", async (req, res) => {
  const user = (req as AuthedRequest).user;
  const name = typeof req.body?.name === "string" ? req.body.name.trim() : "";
  if (!name) {
    return res.status(400).json({ error: "name is required" });
  }
  if (name.length > 100) {
    return res.status(400).json({ error: "name must be at most 100 characters" });
  }
  if (!isValidObjectId(String(user._id))) {
    return res.status(401).json({ error: "Invalid token" });
  }

  try {
    const org = await FlagpilotOrganization.create({ name, isPersonal: false, isolationTier: "pool" });
    await FlagpilotMembership.create({ orgId: org._id, userId: user._id, role: "owner" });
    return res.status(201).json({
      _id: String(org._id),
      name: org.name,
      isPersonal: false,
      isolationTier: org.isolationTier,
      role: "owner",
      createdAt: org.createdAt,
    });
  } catch (err) {
    reportError(err);
    return res.status(500).json({ error: "failed to create organization" });
  }
});

/** Members of an org. Any member can see who else is in it. */
router.get("/:orgId/members", async (req, res) => {
  try {
    const role = await callerRole(req, res);
    if (!role) return;

    const memberships = await FlagpilotMembership.find({ orgId: req.params.orgId }).sort({ createdAt: 1 }).lean();
    const users = await UserModel.find({ _id: { $in: memberships.map((m) => m.userId) } })
      .select("name email")
      .lean();
    return res.json(serializeMembers(memberships, users));
  } catch (err) {
    reportError(err);
    return res.status(500).json({ error: "failed to fetch members" });
  }
});

/** Adds an existing user (by email). Admins add members/admins; only owners can add owners. */
router.post("/:orgId/members", async (req, res) => {
  try {
    const role = await callerRole(req, res);
    if (!role) return;
    if (!roleAtLeast(role, "admin")) {
      return res.status(403).json({ error: "This action requires the admin role" });
    }

    const email = typeof req.body?.email === "string" ? req.body.email.trim().toLowerCase() : "";
    const newRole = req.body?.role ?? "member";
    if (!email) {
      return res.status(400).json({ error: "email is required" });
    }
    if (!isFlagpilotRole(newRole)) {
      return res.status(400).json({ error: "role must be owner, admin or member" });
    }
    if (newRole === "owner" && role !== "owner") {
      return res.status(403).json({ error: "Only an owner can add another owner" });
    }

    const invitee = await UserModel.findOne({ email }).select("name email").lean();
    if (!invitee) {
      return res.status(404).json({ error: "No user with that email has an account yet" });
    }

    try {
      const membership = await FlagpilotMembership.create({
        orgId: req.params.orgId,
        userId: invitee._id,
        role: newRole,
      });
      return res.status(201).json(serializeMembers([membership], [invitee])[0]);
    } catch (err: unknown) {
      if ((err as { code?: number })?.code === 11000) {
        return res.status(409).json({ error: "That user is already a member" });
      }
      throw err;
    }
  } catch (err) {
    reportError(err);
    return res.status(500).json({ error: "failed to add member" });
  }
});

/** Changes a member's role. Nobody changes their own role, and the last owner can't be demoted. */
router.patch("/:orgId/members/:userId", async (req, res) => {
  try {
    const role = await callerRole(req, res);
    if (!role) return;
    if (!roleAtLeast(role, "admin")) {
      return res.status(403).json({ error: "This action requires the admin role" });
    }

    const { orgId, userId } = req.params;
    const newRole = req.body?.role;
    if (!isFlagpilotRole(newRole)) {
      return res.status(400).json({ error: "role must be owner, admin or member" });
    }
    if (userId === String((req as AuthedRequest).user._id)) {
      return res.status(400).json({ error: "You can't change your own role" });
    }

    const target = isValidObjectId(userId) ? await FlagpilotMembership.findOne({ orgId, userId }) : null;
    if (!target) {
      return res.status(404).json({ error: "member not found" });
    }
    if ((target.role === "owner" || newRole === "owner") && role !== "owner") {
      return res.status(403).json({ error: "Only an owner can grant or remove the owner role" });
    }
    if (target.role === "owner" && newRole !== "owner" && (await countOwners(orgId)) <= 1) {
      return res.status(409).json({ error: "An organization must keep at least one owner" });
    }

    target.role = newRole;
    await target.save();
    const users = await UserModel.find({ _id: target.userId }).select("name email").lean();
    return res.json(serializeMembers([target], users)[0]);
  } catch (err) {
    reportError(err);
    return res.status(500).json({ error: "failed to update member" });
  }
});

/** Removes a member (or lets a member leave). The last owner can't be removed. */
router.delete("/:orgId/members/:userId", async (req, res) => {
  try {
    const role = await callerRole(req, res);
    if (!role) return;

    const { orgId, userId } = req.params;
    const isSelf = userId === String((req as AuthedRequest).user._id);
    if (!isSelf && !roleAtLeast(role, "admin")) {
      return res.status(403).json({ error: "This action requires the admin role" });
    }

    const target = isValidObjectId(userId) ? await FlagpilotMembership.findOne({ orgId, userId }) : null;
    if (!target) {
      return res.status(404).json({ error: "member not found" });
    }
    if (target.role === "owner" && !isSelf && role !== "owner") {
      return res.status(403).json({ error: "Only an owner can remove another owner" });
    }
    if (target.role === "owner" && (await countOwners(orgId)) <= 1) {
      return res.status(409).json({ error: "An organization must keep at least one owner" });
    }

    await FlagpilotMembership.deleteOne({ _id: target._id });
    return res.json({ status: "removed" });
  } catch (err) {
    reportError(err);
    return res.status(500).json({ error: "failed to remove member" });
  }
});

export default router;
