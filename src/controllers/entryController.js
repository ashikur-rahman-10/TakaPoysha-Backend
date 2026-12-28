const mongoose = require("mongoose");
const Entry = require("../models/Entry");
const Category = require("../models/Category");
const IncomeSource = require("../models/IncomeSource");
const Account = require("../models/Account");
const MonthlyRecord = require("../models/MonthlyRecord");
const asyncHandler = require("../utils/asyncHandler");
const EntryHistory = require("../models/EntryHistory");
const { isObjectId, isValidDateKey, escapeRegex } = require("../utils/helpers");
const history = require("../utils/history");
const atomic = require("../utils/atomic");
const User = require("../models/User");
const family = require("../utils/family");

const LOAN_TYPES = ["lend", "repay_in", "borrow", "repay_out"];
const TYPES = ["expense", "income", "withdrawal", "deposit", "transfer", "inflow", ...LOAN_TYPES];
// An entry may change its type inside its own group (money out of the wallet / money into the wallet).
// Example: an "Other cash in" entry that was really a loan paid back becomes "repay_in".
const OUT_GROUP = ["expense", "deposit", "lend", "repay_out"];
const IN_GROUP = ["inflow", "withdrawal", "repay_in", "borrow"];

const bad = (res, message, extra = {}) => res.status(400).json({ success: false, message, ...extra });

// expense -> category. income / inflow -> source. withdrawal and loans have neither (loans have a person).
const refFieldOf = (type) => (type === "expense" ? "categoryId" : type === "income" || type === "inflow" ? "sourceId" : null);
const isLoan = (type) => LOAN_TYPES.includes(type);

// Checks that every id belongs to this user (and, for sources, has the right kind). Returns a Set of valid ids.
const validRefIds = async (userId, type, ids) => {
    const unique = [...new Set(ids.map(String))];
    if (type === "expense") {
        const found = await Category.find({ _id: { $in: unique }, userId }).select("_id").lean();
        return new Set(found.map((f) => String(f._id)));
    }
    const found = await IncomeSource.find({ _id: { $in: unique }, userId, kind: type }).select("_id").lean();
    return new Set(found.map((f) => String(f._id)));
};

const refMessage = (type) => (type === "expense" ? "Category required" : type === "income" ? "Income source required" : "Cash-in source required");
// Entries of these types never use an extra account (transfer has its own from / to)
const noAccount = (type) => type === "withdrawal" || type === "deposit" || type === "transfer";
const isPlace = (v) => v === "wallet" || v === "bank";

// Which of these account ids belong to this user? -> Set of ids
const ownedAccounts = async (userId, ids) => {
    const unique = [...new Set(ids.filter((id) => isObjectId(String(id))).map(String))];
    if (!unique.length) return new Set();
    const found = await Account.find({ _id: { $in: unique }, userId, kind: { $ne: "family" } }).select("_id").lean();
    return new Set(found.map((f) => String(f._id)));
};
// "" / undefined -> no account (main wallet / bank). Returns { ok, value }.
const checkAccount = (v, owned) => {
    if (v === undefined || v === null || v === "") return { ok: true, value: undefined };
    return owned.has(String(v)) ? { ok: true, value: String(v) } : { ok: false };
};
// transfer: from / to are "wallet", "bank" or an owned account id. Wallet <-> bank is a withdrawal / deposit, not a transfer.
const checkTransfer = (from, to, owned) => {
    const f = String(from || "");
    const t = String(to || "");
    const okPlace = (x) => isPlace(x) || owned.has(x);
    if (!okPlace(f) || !okPlace(t)) return "Choose both accounts";
    if (f === t) return "From and To must be different";
    if (isPlace(f) && isPlace(t)) return "Use Bank withdrawal / Bank deposit for wallet and bank";
    return "";
};
const cleanPerson = (v) => String(v || "").trim().replace(/\s+/g, " ").slice(0, 80);

// tags: ["rent", "family"] or "rent, family" -> max 10 short unique tags
const cleanTags = (v) => {
    const list = Array.isArray(v) ? v : String(v || "").split(",");
    return [...new Set(list.map((t) => String(t).trim().replace(/^#/, "").slice(0, 30)).filter(Boolean))].slice(0, 10);
};
const cleanPayment = (v) => String(v || "").trim().slice(0, 40);

const parseAmount = (v) => {
    if (v === "" || v === null || v === undefined) return NaN;
    const n = Number(v);
    return Number.isFinite(n) ? n : NaN;
};

// GET /api/entries?from&to&type&categoryId&sourceId&q&deleted=1&page&limit
const list = asyncHandler(async (req, res) => {
    const { from, to, type, categoryId, sourceId, q, deleted, tag, paymentMethod } = req.query;
    const page = Math.max(parseInt(req.query.page, 10) || 1, 1);
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 50, 1), 200);

    const filter = { userId: req.user._id, deletedAt: deleted === "1" ? { $ne: null } : null };
    if (from || to) {
        filter.dateKey = {};
        if (from) filter.dateKey.$gte = from;
        if (to) filter.dateKey.$lte = to;
    }
    if (TYPES.includes(type)) filter.type = type;
    if (type === "loan") filter.type = { $in: LOAN_TYPES };
    if (categoryId && isObjectId(categoryId)) filter.categoryId = new mongoose.Types.ObjectId(categoryId);
    if (sourceId && isObjectId(sourceId)) filter.sourceId = new mongoose.Types.ObjectId(sourceId);
    if (tag) filter.tags = String(tag).trim();
    if (paymentMethod) filter.paymentMethod = String(paymentMethod);
    if (q) {
        const rx = { $regex: escapeRegex(q), $options: "i" };
        filter.$or = [{ description: rx }, { person: rx }, { note: rx }, { tags: rx }];
    }

    const [items, total, sums] = await Promise.all([
        Entry.find(filter)
            .sort({ dateKey: -1, createdAt: -1 })
            .skip((page - 1) * limit)
            .limit(limit)
            .lean(),
        Entry.countDocuments(filter),
        Entry.aggregate([{ $match: filter }, { $group: { _id: "$type", total: { $sum: "$amount" } } }]),
    ]);

    const totals = Object.fromEntries(TYPES.map((t) => [t, 0]));
    sums.forEach((s) => {
        totals[s._id] = s.total;
    });

    res.json({ success: true, data: { items, total, page, limit, totals } });
});

// POST /api/entries/bulk  { type, dateKey, rows: [{ categoryId|sourceId|person, description, amount, dateKey? }] }
const bulkCreate = asyncHandler(async (req, res) => {
    const { type, dateKey, rows } = req.body || {};
    if (!TYPES.includes(type)) return bad(res, "Invalid type");
    if (!Array.isArray(rows) || rows.length === 0) return bad(res, "No rows to save");
    if (rows.length > 200) return bad(res, "Too many rows (max 200)");
    if (dateKey !== undefined && !isValidDateKey(dateKey)) return bad(res, "Invalid date");

    const refField = refFieldOf(type);
    const validIds = refField
        ? await validRefIds(
              req.user._id,
              type,
              rows.map((r) => r[refField]).filter((id) => isObjectId(id))
          )
        : new Set();

    const owned = await ownedAccounts(
        req.user._id,
        rows.flatMap((r) => [r.accountId, r.fromAccount, r.toAccount]).filter(Boolean)
    );

    const errors = [];
    const docs = rows.map((row, i) => {
        const rowDate = row.dateKey || dateKey;
        const amount = parseAmount(row.amount);
        if (!isValidDateKey(rowDate)) errors.push({ row: i, field: "dateKey", message: "Invalid date" });
        if (refField && (!isObjectId(row[refField]) || !validIds.has(String(row[refField])))) {
            errors.push({ row: i, field: refField, message: refMessage(type) });
        }
        if (isLoan(type) && !cleanPerson(row.person)) errors.push({ row: i, field: "person", message: "Person required" });
        if (Number.isNaN(amount) || amount === 0) errors.push({ row: i, field: "amount", message: "Amount must be a number" });
        const doc = {
            userId: req.user._id,
            type,
            dateKey: rowDate,
            description: String(row.description || "").trim().slice(0, 200),
            amount,
            tags: cleanTags(row.tags),
            paymentMethod: cleanPayment(row.paymentMethod),
        };
        if (refField) doc[refField] = row[refField];
        if (type === "transfer") {
            const msg = checkTransfer(row.fromAccount, row.toAccount, owned);
            if (msg) errors.push({ row: i, field: "fromAccount", message: msg });
            doc.fromAccount = String(row.fromAccount || "");
            doc.toAccount = String(row.toAccount || "");
        } else if (!noAccount(type)) {
            const acc = checkAccount(row.accountId, owned);
            if (!acc.ok) errors.push({ row: i, field: "accountId", message: "Account not found" });
            else if (acc.value) doc.accountId = acc.value;
            if (type === "expense" && !doc.accountId && row.fromBank === true) doc.fromBank = true;
        }
        if (isLoan(type)) doc.person = cleanPerson(row.person);
        return doc;
    });

    if (errors.length) return bad(res, `Row ${errors[0].row + 1}: ${errors[0].message}`, { errors });

    // expenses paid with a family member's money: the member gets the same expense
    const mirrors = [];
    const used = {};
    for (let i = 0; i < docs.length; i += 1) {
        const linkId = type === "expense" ? rows[i].familyLinkId : null;
        if (!linkId) continue;
        const found = await family.myLink(linkId, req.user._id);
        if (!found) return bad(res, "Family member not found");
        const left = await family.remaining(found.link._id, found.otherId);
        used[linkId] = family.round((used[linkId] || 0) + docs[i].amount);
        if (docs[i].amount < 0 || used[linkId] > left) return bad(res, `Only ${left} of this family money is left`);
        Object.assign(docs[i], { familyLinkId: found.link._id, familyKind: "spend", familyGroup: String(family.newId()), familyOwnerId: found.otherId });
        delete docs[i].accountId;
        delete docs[i].fromBank;
        mirrors.push(await family.mirrorOfSpend(found.link, docs[i], req.user));
    }

    const created = await atomic(async (session) => {
        const opt = session ? { session } : {};
        const mine = await Entry.insertMany(docs, opt);
        if (mirrors.length) await Entry.insertMany(mirrors, opt);
        return mine;
    });
    await history.log(created.map((e) => ({ userId: req.user._id, entryId: e._id, action: "create", summary: history.describe(e) })));
    res.status(201).json({ success: true, data: { count: created.length, items: created } });
});

// PATCH /api/entries/:id   (may also change `type` inside its group, see OUT_GROUP / IN_GROUP)
const update = asyncHandler(async (req, res) => {
    const { id } = req.params;
    if (!isObjectId(id)) return bad(res, "Invalid id");
    const entry = await Entry.findOne({ _id: id, userId: req.user._id, deletedAt: null });
    if (!entry) return res.status(404).json({ success: false, message: "Entry not found" });

    const body = req.body || {};
    const spender = entry.familyKind === "spend" && String(entry.familyOwnerId) !== String(req.user._id);
    if (entry.familyKind) {
        if (entry.familyKind !== "spend") return bad(res, "Change this from the Family page");
        const changed = (key, value) => body[key] !== undefined && String(body[key]) !== String(value ?? "");
        if (changed("type", entry.type)) return bad(res, "The type of a family expense cannot be changed");
        if (!spender && (changed("amount", entry.amount) || changed("dateKey", entry.dateKey) || changed("description", entry.description))) {
            return bad(res, "Only your family member can change this expense. You can change its category and note.");
        }
        if (spender && body.amount !== undefined) {
            const left = await family.remaining(entry.familyLinkId, entry.familyOwnerId);
            const next = parseAmount(body.amount);
            if (next < 0 || next > family.round(left + entry.amount)) return bad(res, `Only ${family.round(left + entry.amount)} of this family money is left`);
        }
        delete body.accountId;
        delete body.fromBank;
    }
    const before = history.snapshot(entry);
    const oldType = entry.type;
    let type = oldType;
    if (body.type !== undefined && body.type !== oldType) {
        const sameGroup = (OUT_GROUP.includes(oldType) && OUT_GROUP.includes(body.type)) || (IN_GROUP.includes(oldType) && IN_GROUP.includes(body.type));
        if (!sameGroup) return bad(res, "This entry cannot be changed to that type");
        type = body.type;
    }

    if (body.dateKey !== undefined) {
        if (!isValidDateKey(body.dateKey)) return bad(res, "Invalid date");
        entry.dateKey = body.dateKey;
    }
    if (body.amount !== undefined) {
        const amount = parseAmount(body.amount);
        if (Number.isNaN(amount) || amount === 0) return bad(res, "Amount must be a number");
        entry.amount = amount;
    }

    // what this type needs: a category, a source, a person, or nothing
    const refField = refFieldOf(type);
    const typeChanged = type !== oldType;
    if (refField) {
        const next = body[refField] !== undefined ? body[refField] : typeChanged ? undefined : entry[refField];
        const ok = next && isObjectId(String(next)) && (await validRefIds(req.user._id, type, [String(next)])).has(String(next));
        if (!ok) return bad(res, refMessage(type));
        entry[refField] = next;
    }
    ["categoryId", "sourceId"].forEach((f) => {
        if (f !== refField) entry[f] = undefined; // not used by this type any more
    });
    if (isLoan(type)) {
        const person = cleanPerson(body.person !== undefined ? body.person : entry.person);
        if (!person) return bad(res, "Person required");
        entry.person = person;
    } else {
        entry.person = "";
    }

    entry.type = type;
    if (type === "transfer") {
        const from = body.fromAccount !== undefined ? body.fromAccount : entry.fromAccount;
        const to = body.toAccount !== undefined ? body.toAccount : entry.toAccount;
        const owned = await ownedAccounts(req.user._id, [from, to]);
        const msg = checkTransfer(from, to, owned);
        if (msg) return bad(res, msg);
        entry.fromAccount = String(from);
        entry.toAccount = String(to);
        entry.accountId = undefined;
    } else if (noAccount(type)) {
        entry.accountId = undefined;
    } else if (body.accountId !== undefined) {
        const owned = await ownedAccounts(req.user._id, [body.accountId]);
        const acc = checkAccount(body.accountId, owned);
        if (!acc.ok) return bad(res, "Account not found");
        entry.accountId = acc.value;
    }
    // only an expense of the main money can be paid from the bank
    if (type !== "expense" || entry.accountId) entry.fromBank = undefined;
    else if (body.fromBank !== undefined) entry.fromBank = body.fromBank === true ? true : undefined;
    if (body.description !== undefined) entry.description = String(body.description).trim().slice(0, 200);
    if (body.note !== undefined) entry.note = String(body.note).trim().slice(0, 500);
    if (body.tags !== undefined) entry.tags = cleanTags(body.tags);
    if (body.paymentMethod !== undefined) entry.paymentMethod = cleanPayment(body.paymentMethod);

    await entry.save();
    if (spender) {
        const holder = await User.findById(req.user._id).lean();
        await Entry.updateOne(
            { userId: entry.familyOwnerId, familyGroup: entry.familyGroup },
            { $set: { amount: entry.amount, dateKey: entry.dateKey, description: `${entry.description ? `${entry.description} ` : ""}(via ${family.personName(holder)})`.slice(0, 200) } }
        );
    }
    const changes = history.diff(before, history.snapshot(entry));
    if (changes.length) await history.log({ userId: req.user._id, entryId: entry._id, action: "update", changes });
    res.json({ success: true, data: entry });
});

// DELETE /api/entries/:id (soft delete -> Trash)
const remove = asyncHandler(async (req, res) => {
    if (!isObjectId(req.params.id)) return bad(res, "Invalid id");
    const current = await Entry.findOne({ _id: req.params.id, userId: req.user._id, deletedAt: null }).lean();
    if (current?.familyKind) {
        if (current.familyKind !== "spend") return bad(res, "Delete this from the Family page");
        if (String(current.familyOwnerId) === String(req.user._id)) return bad(res, "Only your family member can delete this expense");
        await Entry.updateMany({ familyGroup: current.familyGroup, familyLinkId: current.familyLinkId }, { $set: { deletedAt: new Date() } });
        return res.json({ success: true, data: { deleted: true } });
    }
    const entry = await Entry.findOneAndUpdate(
        { _id: req.params.id, userId: req.user._id, deletedAt: null },
        { $set: { deletedAt: new Date() } },
        { new: true }
    );
    if (!entry) return res.status(404).json({ success: false, message: "Entry not found" });
    await history.log({ userId: req.user._id, entryId: entry._id, action: "delete", summary: history.describe(entry) });
    res.json({ success: true, data: { deleted: true } });
});

// POST /api/entries/:id/restore
const restore = asyncHandler(async (req, res) => {
    if (!isObjectId(req.params.id)) return bad(res, "Invalid id");
    const current = await Entry.findOne({ _id: req.params.id, userId: req.user._id, deletedAt: { $ne: null } }).lean();
    if (current?.familyKind) {
        if (current.familyKind !== "spend" || String(current.familyOwnerId) === String(req.user._id)) return bad(res, "This entry cannot be restored");
        const left = await family.remaining(current.familyLinkId, current.familyOwnerId);
        if (current.amount > left) return bad(res, `Only ${left} of this family money is left`);
        await Entry.updateMany({ familyGroup: current.familyGroup, familyLinkId: current.familyLinkId }, { $set: { deletedAt: null } });
        return res.json({ success: true, data: current });
    }
    const entry = await Entry.findOneAndUpdate(
        { _id: req.params.id, userId: req.user._id, deletedAt: { $ne: null } },
        { $set: { deletedAt: null } },
        { new: true }
    );
    if (!entry) return res.status(404).json({ success: false, message: "Entry not found" });
    res.json({ success: true, data: entry });
});

// GET /api/entries/suggestions?type=expense -> most used descriptions (+ their category/source)
const suggestions = asyncHandler(async (req, res) => {
    const type = TYPES.includes(req.query.type) ? req.query.type : "expense";
    const refField = refFieldOf(type);
    const rows = await Entry.aggregate([
        { $match: { userId: req.user._id, type, deletedAt: null, description: { $ne: "" } } },
        {
            $group: {
                _id: { d: { $toLower: "$description" }, r: refField ? `$${refField}` : null },
                description: { $first: "$description" },
                count: { $sum: 1 },
            },
        },
        { $sort: { count: -1 } },
        { $limit: 300 },
    ]);
    res.json({ success: true, data: rows.map((r) => ({ description: r.description, refId: r._id.r, count: r.count })) });
});

// POST /api/entries/delete-all  { confirm: "DELETE" } -> removes every entry and month adjustment of this user
// (settings, categories and sources stay). Useful before importing the Excel file again.
const deleteAll = asyncHandler(async (req, res) => {
    if (req.body?.confirm !== "DELETE") return bad(res, 'Send { "confirm": "DELETE" } to confirm');
    const [entries, months] = await Promise.all([Entry.deleteMany({ userId: req.user._id, familyKind: { $exists: false } }), MonthlyRecord.deleteMany({ userId: req.user._id }), EntryHistory.deleteMany({ userId: req.user._id })]);
    res.json({ success: true, data: { entries: entries.deletedCount, months: months.deletedCount } });
});

// POST /api/entries/bulk-update  { ids: [...], action, value }
//   action "delete"      -> move to Trash
//   action "restore"     -> take back from Trash
//   action "setDate"     -> value: "2026-12-01"
//   action "setCategory" -> value: categoryId (only expense entries are changed)
//   action "setSource"   -> value: sourceId   (only income / other cash in entries of the same kind are changed)
//   action "setPayment"  -> value: payment method text
//   action "addTag"      -> value: tag text
const bulkUpdate = asyncHandler(async (req, res) => {
    const { ids, action, value } = req.body || {};
    const list = Array.isArray(ids) ? [...new Set(ids.map(String))].filter(isObjectId) : [];
    if (!list.length) return bad(res, "Select at least one entry");
    if (list.length > 500) return bad(res, "Too many entries (max 500)");
    const userId = req.user._id;
    const base = { _id: { $in: list }, userId, familyKind: { $exists: false } }; // family entries are changed one by one
    let result;
    let changed = [];

    if (action === "delete") {
        const found = await Entry.find({ ...base, deletedAt: null }).lean();
        result = await Entry.updateMany({ ...base, deletedAt: null }, { $set: { deletedAt: new Date() } });
        changed = found.map((e) => ({ entryId: e._id, summary: `deleted: ${history.describe(e)}` }));
    } else if (action === "restore") {
        const found = await Entry.find({ ...base, deletedAt: { $ne: null } }).lean();
        result = await Entry.updateMany({ ...base, deletedAt: { $ne: null } }, { $set: { deletedAt: null } });
        changed = found.map((e) => ({ entryId: e._id, summary: `restored: ${history.describe(e)}` }));
    } else {
        const live = { ...base, deletedAt: null };
        let filter = live;
        let update;
        let field;
        if (action === "setDate") {
            if (!isValidDateKey(value)) return bad(res, "Invalid date");
            update = { dateKey: value };
            field = "dateKey";
        } else if (action === "setCategory") {
            if (!isObjectId(value) || !(await Category.exists({ _id: value, userId }))) return bad(res, "Category not found");
            filter = { ...live, type: "expense" };
            update = { categoryId: value };
            field = "categoryId";
        } else if (action === "setSource") {
            const src = isObjectId(value) ? await IncomeSource.findOne({ _id: value, userId }).lean() : null;
            if (!src) return bad(res, "Source not found");
            filter = { ...live, type: src.kind === "inflow" ? "inflow" : "income" };
            update = { sourceId: value };
            field = "sourceId";
        } else if (action === "setPayment") {
            update = { paymentMethod: cleanPayment(value) };
            field = "paymentMethod";
        } else if (action === "addTag") {
            const tag = cleanTags(value)[0];
            if (!tag) return bad(res, "Tag required");
            const found = await Entry.find({ ...live, tags: { $ne: tag } }).select("_id").lean();
            result = await Entry.updateMany({ ...live, tags: { $ne: tag } }, { $addToSet: { tags: tag } });
            changed = found.map((e) => ({ entryId: e._id, changes: [{ field: "tags", from: "", to: `+${tag}` }] }));
        } else {
            return bad(res, "Unknown action");
        }
        if (update) {
            const found = await Entry.find(filter).lean();
            result = await Entry.updateMany(filter, { $set: update });
            changed = found
                .filter((e) => String(e[field] ?? "") !== String(update[field]))
                .map((e) => ({ entryId: e._id, changes: [{ field, from: String(e[field] ?? ""), to: String(update[field]) }] }));
        }
    }

    await history.log(changed.map((c) => ({ userId, action: "bulk", ...c })));
    res.json({ success: true, data: { matched: result.matchedCount, changed: result.modifiedCount } });
});

// GET /api/entries/:id/history  and  GET /api/history?limit=100 (latest changes of every entry)
const entryHistory = asyncHandler(async (req, res) => {
    if (!isObjectId(req.params.id)) return bad(res, "Invalid id");
    const items = await EntryHistory.find({ userId: req.user._id, entryId: req.params.id }).sort({ at: -1 }).limit(100).lean();
    res.json({ success: true, data: items });
});

const recentHistory = asyncHandler(async (req, res) => {
    const limit = Math.min(Math.max(parseInt(req.query.limit, 10) || 100, 1), 300);
    const items = await EntryHistory.find({ userId: req.user._id }).sort({ at: -1 }).limit(limit).lean();
    res.json({ success: true, data: items });
});

module.exports = { list, bulkCreate, bulkUpdate, update, remove, restore, suggestions, deleteAll, entryHistory, recentHistory, LOAN_TYPES };
