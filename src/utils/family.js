const mongoose = require("mongoose");
const FamilyLink = require("../models/FamilyLink");
const Entry = require("../models/Entry");
const Account = require("../models/Account");
const IncomeSource = require("../models/IncomeSource");
const Category = require("../models/Category");
const User = require("../models/User");

// How shared money is written down. "owner" gave the money, "holder" has it now.
//   give    owner: transfer from wallet / bank / account -> account "<holder> (Family)"   holder: other cash in
//   spend   holder: expense (from the wallet)                                            owner: the same expense, paid from that account
//   return  owner: transfer from that account -> wallet / bank / account                 holder: negative other cash in
// The two entries of one action share familyGroup.

const same = (a, b) => String(a) === String(b);
const low = (s) => String(s || "").trim().toLowerCase();
const round = (n) => Math.round(n * 100) / 100;
const newId = () => new mongoose.Types.ObjectId();

const personName = (user) => String(user?.displayName || String(user?.email || "").split("@")[0] || "Family").slice(0, 40);

// the active link `linkId` of this user, with the other side -> { link, meIsFrom, otherId } or null
const myLink = async (linkId, userId) => {
    if (!mongoose.isValidObjectId(linkId)) return null;
    const link = await FamilyLink.findOne({ _id: linkId, status: "active" });
    if (!link) return null;
    const meIsFrom = same(link.fromUser, userId);
    if (!meIsFrom && !same(link.toUser, userId)) return null;
    return { link, meIsFrom, otherId: meIsFrom ? link.toUser : link.fromUser };
};

// money of `ownerId` that the other side of the link still holds
const totals = async (linkId, ownerId) => {
    const rows = await Entry.find({ userId: ownerId, familyLinkId: linkId, familyOwnerId: ownerId, deletedAt: null }).select("familyKind amount").lean();
    const sum = (kind) => round(rows.reduce((total, e) => total + (e.familyKind === kind ? e.amount : 0), 0));
    const given = sum("give");
    const spent = sum("spend");
    const returned = sum("return");
    return { given, spent, returned, left: round(given - spent - returned) };
};

const remaining = async (linkId, ownerId) => (await totals(linkId, ownerId)).left;

const uniqueName = async (Model, userId, base) => {
    let name = base.slice(0, 60);
    for (let i = 2; await Model.findOne({ userId, name }).select("_id").lean(); i += 1) name = `${base.slice(0, 55)} ${i}`;
    return name;
};

// owner's account that shows the money the holder has (created at the first use)
const holderAccount = async (link, ownerId) => {
    const ownerIsFrom = same(link.fromUser, ownerId);
    const field = ownerIsFrom ? "fromAccountId" : "toAccountId";
    if (link[field] && (await Account.findOne({ _id: link[field], userId: ownerId }).select("_id").lean())) return link[field];
    const holder = await User.findById(ownerIsFrom ? link.toUser : link.fromUser).lean();
    const name = await uniqueName(Account, ownerId, `${personName(holder)} (Family)`);
    const account = await Account.create({ userId: ownerId, name, kind: "family", color: "#B07AA1" });
    link[field] = account._id;
    await link.save();
    return account._id;
};

// holder's "other cash in" source for money from the owner
const ownerSource = async (link, holderId) => {
    const holderIsFrom = same(link.fromUser, holderId);
    const field = holderIsFrom ? "fromSourceId" : "toSourceId";
    if (link[field] && (await IncomeSource.findOne({ _id: link[field], userId: holderId }).select("_id").lean())) return link[field];
    const owner = await User.findById(holderIsFrom ? link.toUser : link.fromUser).lean();
    const name = await uniqueName(IncomeSource, holderId, `From ${personName(owner)}`);
    const source = await IncomeSource.create({ userId: holderId, name, kind: "inflow", group: "family", receivedIn: "wallet", countsAsIncome: false, color: "#B07AA1", order: 99 });
    link[field] = source._id;
    await link.save();
    return source._id;
};

// the owner's category with the same name as the holder's category (created when the owner has none)
const ownerCategory = async (ownerId, holderCategoryId) => {
    const theirs = await Category.findById(holderCategoryId).lean();
    const wanted = [theirs?.name, theirs?.names?.en, theirs?.names?.bn].map(low).filter(Boolean);
    const mine = await Category.find({ userId: ownerId }).lean();
    const hit = mine.find((c) => [c.name, c.names?.en, c.names?.bn].map(low).some((n) => n && wanted.includes(n)));
    if (hit) return hit._id;
    const made = await Category.create({ userId: ownerId, name: theirs?.name || "Family", names: theirs?.names, color: theirs?.color, order: mine.length });
    return made._id;
};

// the owner's copy of a holder's expense
const mirrorOfSpend = async (link, spend, holder) => ({
    userId: spend.familyOwnerId,
    type: "expense",
    dateKey: spend.dateKey,
    categoryId: await ownerCategory(spend.familyOwnerId, spend.categoryId),
    accountId: await holderAccount(link, spend.familyOwnerId),
    description: `${spend.description ? `${spend.description} ` : ""}(via ${personName(holder)})`.slice(0, 200),
    amount: spend.amount,
    familyLinkId: link._id,
    familyKind: "spend",
    familyGroup: spend.familyGroup,
    familyOwnerId: spend.familyOwnerId,
});

module.exports = { same, round, newId, personName, myLink, remaining, totals, holderAccount, ownerSource, ownerCategory, mirrorOfSpend };
