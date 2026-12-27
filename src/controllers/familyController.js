const FamilyLink = require("../models/FamilyLink");
const Entry = require("../models/Entry");
const Account = require("../models/Account");
const User = require("../models/User");
const asyncHandler = require("../utils/asyncHandler");
const atomic = require("../utils/atomic");
const { isObjectId, isValidDateKey } = require("../utils/helpers");
const { same, round, newId, personName, myLink, remaining, totals, holderAccount, ownerSource } = require("../utils/family");

const bad = (res, message) => res.status(400).json({ success: false, message });
const EMAIL_RE = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
const person = (u, email) => ({ name: u ? personName(u) : String(email || "").split("@")[0], email: u?.email || email || "" });

// GET /api/family -> invites, members with both balances, and the latest shared actions
const overview = asyncHandler(async (req, res) => {
    const me = req.user._id;
    const email = String(req.user.email || "").toLowerCase();
    const [mine, incoming] = await Promise.all([
        FamilyLink.find({ $or: [{ fromUser: me }, { toUser: me }], status: { $ne: "ended" } }).lean(),
        email ? FamilyLink.find({ toEmail: email, status: "pending" }).lean() : [],
    ]);

    const members = [];
    const invitesOut = [];
    for (const link of mine) {
        if (link.status === "pending") {
            if (same(link.fromUser, me)) invitesOut.push({ id: link._id, email: link.toEmail });
            continue;
        }
        const other = await User.findById(same(link.fromUser, me) ? link.toUser : link.fromUser).lean();
        const otherId = same(link.fromUser, me) ? link.toUser : link.fromUser;
        const [myMoney, theirMoney, rows] = await Promise.all([
            totals(link._id, me),
            totals(link._id, otherId),
            // my copy of every give, spend and return: of my money and of their money
            Entry.find({ userId: me, familyLinkId: link._id, familyKind: { $in: ["give", "spend", "return"] }, deletedAt: null }).sort({ dateKey: -1, createdAt: -1 }).lean(),
        ]);
        const entriesOf = (mine) =>
            rows
                .filter((e) => same(e.familyOwnerId, me) === mine)
                .map((e) => ({ id: e._id, kind: e.familyKind, dateKey: e.dateKey, amount: Math.abs(e.amount), categoryId: e.categoryId, description: e.description }));
        members.push({
            id: link._id,
            ...person(other),
            myMoneyWithThem: myMoney.left,
            theirMoneyWithMe: theirMoney.left,
            mine: { ...myMoney, entries: entriesOf(true) },
            theirs: { ...theirMoney, entries: entriesOf(false) },
        });
    }

    const invitesIn = [];
    for (const link of incoming) invitesIn.push({ id: link._id, ...person(await User.findById(link.fromUser).lean()) });

    const names = Object.fromEntries(members.map((m) => [String(m.id), m.name]));
    const rows = await Entry.find({ userId: me, familyKind: { $in: ["give", "spend", "return"] }, deletedAt: null }).sort({ dateKey: -1, createdAt: -1 }).limit(100).lean();
    const history = rows.map((e) => ({
        group: e.familyGroup,
        linkId: e.familyLinkId,
        member: names[String(e.familyLinkId)] || "",
        kind: e.familyKind,
        mine: same(e.familyOwnerId, me), // true = my money, false = their money
        dateKey: e.dateKey,
        amount: Math.abs(e.amount),
        description: e.description,
    }));

    res.json({ success: true, data: { members, invitesIn, invitesOut, history } });
});

// POST /api/family/invite { email }
const invite = asyncHandler(async (req, res) => {
    const email = String(req.body?.email || "").trim().toLowerCase();
    if (!EMAIL_RE.test(email)) return bad(res, "Enter a valid email");
    if (email === String(req.user.email || "").toLowerCase()) return bad(res, "You cannot add yourself");
    const me = req.user._id;

    const other = await User.findOne({ email }).lean();
    const links = await FamilyLink.find({ $or: [{ fromUser: me }, { toUser: me }], status: { $ne: "ended" } }).lean();
    const known = links.some((l) => (same(l.fromUser, me) ? l.toEmail === email : other && same(l.fromUser, other._id)));
    if (known) return bad(res, "Already added or invited");
    if (links.length >= 20) return bad(res, "Too many family members (max 20)");

    await FamilyLink.create({ fromUser: me, toEmail: email, status: "pending" });
    res.status(201).json({ success: true, data: { invited: email } });
});

// POST /api/family/:id/accept   (only the person with the invited email)
const accept = asyncHandler(async (req, res) => {
    if (!isObjectId(req.params.id)) return bad(res, "Invalid id");
    const link = await FamilyLink.findOne({ _id: req.params.id, status: "pending", toEmail: String(req.user.email || "").toLowerCase() });
    if (!link) return res.status(404).json({ success: false, message: "Invite not found" });
    link.toUser = req.user._id;
    link.status = "active";
    await link.save();
    res.json({ success: true, data: { accepted: true } });
});

// DELETE /api/family/:id   decline / cancel an invite, or remove a member (only when no money is left on either side)
const end = asyncHandler(async (req, res) => {
    if (!isObjectId(req.params.id)) return bad(res, "Invalid id");
    const me = req.user._id;
    const link = await FamilyLink.findOne({ _id: req.params.id, status: { $ne: "ended" } });
    const invited = link?.status === "pending" && link.toEmail === String(req.user.email || "").toLowerCase();
    if (!link || !(same(link.fromUser, me) || same(link.toUser, me) || invited)) return res.status(404).json({ success: false, message: "Not found" });
    if (link.status === "active" && ((await remaining(link._id, link.fromUser)) !== 0 || (await remaining(link._id, link.toUser)) !== 0)) {
        return bad(res, "Money is still left. Return it first.");
    }
    link.status = "ended";
    await link.save();
    res.json({ success: true, data: { ended: true } });
});

// "wallet" | "bank" | one of my own (not family) accounts
const validPlace = async (userId, value) => {
    if (value === "wallet" || value === "bank") return true;
    if (!isObjectId(value)) return false;
    const account = await Account.findOne({ _id: value, userId }).select("kind").lean();
    return !!account && account.kind !== "family";
};

const readMoney = (res, body) => {
    const amount = round(Number(body?.amount));
    if (!Number.isFinite(amount) || amount <= 0) return void bad(res, "Amount must be more than 0");
    if (!isValidDateKey(body.dateKey)) return void bad(res, "Invalid date");
    return { amount, dateKey: body.dateKey, note: String(body.note || "").trim().slice(0, 150) };
};

const pair = async (link, ownerId, holderId, kind, money, place, holder, owner) => {
    const base = { dateKey: money.dateKey, familyLinkId: link._id, familyKind: kind, familyGroup: String(newId()), familyOwnerId: ownerId };
    const accountId = String(await holderAccount(link, ownerId));
    const sourceId = await ownerSource(link, holderId);
    const label = kind === "give" ? "Given to" : "Returned by";
    const docs = [
        {
            ...base,
            userId: ownerId,
            type: "transfer",
            fromAccount: kind === "give" ? place : accountId,
            toAccount: kind === "give" ? accountId : place,
            amount: money.amount,
            description: money.note || `${label} ${personName(holder)}`,
        },
        {
            ...base,
            userId: holderId,
            type: "inflow",
            sourceId,
            amount: kind === "give" ? money.amount : -money.amount,
            description: money.note || `${kind === "give" ? "From" : "Returned to"} ${personName(owner)}`,
        },
    ];
    await atomic((session) => Entry.insertMany(docs, session ? { session } : {}));
};

// POST /api/family/:id/give { amount, dateKey, from, note }
const give = asyncHandler(async (req, res) => {
    const found = await myLink(req.params.id, req.user._id);
    if (!found) return res.status(404).json({ success: false, message: "Family member not found" });
    const money = readMoney(res, req.body);
    if (!money) return;
    const from = String(req.body.from || "wallet");
    if (!(await validPlace(req.user._id, from))) return bad(res, "Choose where the money comes from");
    const holder = await User.findById(found.otherId).lean();
    await pair(found.link, req.user._id, found.otherId, "give", money, from, holder, req.user);
    res.status(201).json({ success: true, data: { saved: true } });
});

// POST /api/family/:id/return { amount, dateKey, mine, to, note }
//   mine = true  : my money comes back to me (I record it, "to" = where I put it)
//   mine = false : I give their money back (it goes to their wallet)
const giveBack = asyncHandler(async (req, res) => {
    const found = await myLink(req.params.id, req.user._id);
    if (!found) return res.status(404).json({ success: false, message: "Family member not found" });
    const money = readMoney(res, req.body);
    if (!money) return;
    const mine = req.body.mine === true;
    const ownerId = mine ? req.user._id : found.otherId;
    const holderId = mine ? found.otherId : req.user._id;
    const place = mine ? String(req.body.to || "wallet") : "wallet";
    if (mine && !(await validPlace(req.user._id, place))) return bad(res, "Choose where the money goes");
    const left = await remaining(found.link._id, ownerId);
    if (money.amount > left) return bad(res, `Only ${left} is left to return`);
    const other = await User.findById(found.otherId).lean();
    await pair(found.link, ownerId, holderId, "return", money, place, mine ? other : req.user, mine ? req.user : other);
    res.status(201).json({ success: true, data: { saved: true } });
});

// DELETE /api/family/actions/:group   undo a "give" or "return" on both sides
const undo = asyncHandler(async (req, res) => {
    const group = String(req.params.group);
    const own = await Entry.findOne({ userId: req.user._id, familyGroup: group, deletedAt: null }).lean();
    if (!own || !["give", "return"].includes(own.familyKind)) return res.status(404).json({ success: false, message: "Not found" });
    if (own.familyKind === "give" && (await remaining(own.familyLinkId, own.familyOwnerId)) < Math.abs(own.amount)) {
        return bad(res, "This money is already spent or returned, so it cannot be deleted");
    }
    await atomic((session) => Entry.updateMany({ familyGroup: group, familyLinkId: own.familyLinkId }, { $set: { deletedAt: new Date() } }, session ? { session } : {}));
    res.json({ success: true, data: { deleted: true } });
});

module.exports = { overview, invite, accept, end, give, giveBack, undo };
