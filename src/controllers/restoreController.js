const mongoose = require("mongoose");
const Entry = require("../models/Entry");
const Category = require("../models/Category");
const IncomeSource = require("../models/IncomeSource");
const Account = require("../models/Account");
const MonthlyRecord = require("../models/MonthlyRecord");
const Settings = require("../models/Settings");
const RecurringEntry = require("../models/RecurringEntry");
const EntryHistory = require("../models/EntryHistory");
const DashboardLayout = require("../models/DashboardLayout");
const FamilyLink = require("../models/FamilyLink");
const asyncHandler = require("../utils/asyncHandler");
const { isValidDateKey } = require("../utils/helpers");
const { ALLOWED: SETTINGS_KEYS } = require("./settingsController");

const LIMITS = { entries: 15000, categories: 200, incomeSources: 200, monthlyRecords: 600, recurringEntries: 100, accounts: 50 };
const ENTRY_TYPES = ["expense", "income", "withdrawal", "deposit", "transfer", "inflow", "lend", "repay_in", "borrow", "repay_out"];
const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

const bad = (res, message) => res.status(400).json({ success: false, message });
const low = (s) => String(s || "").trim().toLowerCase();
const asDate = (v) => {
    const d = v ? new Date(v) : null;
    return d && !Number.isNaN(d.getTime()) ? d : undefined;
};
const newId = () => new mongoose.Types.ObjectId();

// Runs fn(session) in a transaction (Atlas supports them), so a failed restore never leaves half of the data.
// A local MongoDB without a replica set cannot do transactions: then it runs without one.
const atomic = async (fn) => {
    const session = await mongoose.startSession();
    try {
        let out;
        await session.withTransaction(async () => {
            out = await fn(session);
        });
        return out;
    } catch (err) {
        if (/replica set|Transaction numbers/i.test(String(err.message))) return fn(null);
        throw err;
    } finally {
        session.endSession();
    }
};

// POST /api/restore  { mode, settings, backup: <the JSON file from Download backup> }
//   replace:       (full backup only) deletes this account's data, then loads the backup, settings included.
//   replacePeriod: (month / year / date backup only) replaces the entries and month records of that period, nothing else.
//                  A separate name, so a server that does not know periods refuses it instead of wiping everything.
//   merge:         keeps what is here. Categories / sources are matched by name, duplicate entries are skipped.
//   settings: true also brings back the settings, dashboard layout, recurring rules and the details of categories,
//             sources and accounts (colour, budget, opening balance ...). A full replace and a fresh account always do.
// Family money entries are shared with another account, so no restore deletes them.
// Every id inside the backup is replaced by a new one, so a backup can never touch another account.
const restore = asyncHandler(async (req, res) => {
    const { mode, backup, settings: withSettings } = req.body || {};
    if (!["replace", "replacePeriod", "merge"].includes(mode)) return bad(res, 'mode must be "replace", "replacePeriod" or "merge"');
    if (!backup || backup.app !== "TakaPoysha") return bad(res, "This is not a TakaPoysha backup file");
    const range = backup.range;
    if (range !== undefined && !(isValidDateKey(range?.from) && isValidDateKey(range?.to) && range.from <= range.to)) return bad(res, "Backup problem: bad date range");
    if (mode === "replace" && range) return bad(res, "This backup holds one period only, it cannot replace everything");
    if (mode === "replacePeriod" && !range) return bad(res, "This is a full backup, it has no period");

    const lists = {};
    for (const key of Object.keys(LIMITS)) {
        const list = backup[key] === undefined ? [] : backup[key];
        if (!Array.isArray(list)) return bad(res, `Backup problem: ${key} must be a list`);
        if (list.length > LIMITS[key]) return bad(res, `Backup too big: ${key} has more than ${LIMITS[key]} items`);
        lists[key] = list;
    }
    if (mode === "replace" && lists.entries.length === 0 && lists.categories.length === 0) return bad(res, "The backup is empty");
    if (mode === "replacePeriod" && lists.entries.length === 0) return bad(res, "This backup has no entries, so nothing would be left in that period");

    const userId = req.user._id;
    const wipe = mode === "replace";
    const fresh = !wipe && (await Entry.countDocuments({ userId })) === 0;
    const applySettings = wipe || fresh || withSettings === true; // settings, recurring rules, dashboard layout
    const overwriteMonths = mode !== "merge" || fresh;

    // what a full replace keeps: family money entries and everything they (or a family link) point to
    const kept = { categories: [], incomeSources: [], accounts: [] };
    if (wipe) {
        const [shared, links] = await Promise.all([
            Entry.find({ userId, familyKind: { $exists: true } }).lean(),
            FamilyLink.find({ $or: [{ fromUser: userId }, { toUser: userId }] }).lean(),
        ]);
        const ids = (list) => [...new Set(list.filter(Boolean).map(String))];
        kept.categories = ids(shared.map((e) => e.categoryId));
        kept.incomeSources = ids([...shared.map((e) => e.sourceId), ...links.flatMap((l) => [l.fromSourceId, l.toSourceId])]);
        kept.accounts = ids([...shared.flatMap((e) => [e.accountId, e.fromAccount, e.toAccount]), ...links.flatMap((l) => [l.fromAccountId, l.toAccountId])]).filter((id) => mongoose.isValidObjectId(id));
    }
    // documents that are still there after the delete step
    const present = (Model, keptIds) => Model.find({ userId, ...(wipe ? { _id: { $in: keptIds } } : {}) }).lean();

    // ---------- 1. build everything in memory (nothing is written yet)
    const existingCats = await present(Category, kept.categories);
    const existingSrcs = await present(IncomeSource, kept.incomeSources);
    const catByName = new Map(existingCats.map((c) => [low(c.name), c]));
    const srcByName = new Map(existingSrcs.map((s) => [`${s.kind}|${low(s.name)}`, s]));
    const catMap = new Map(); // old id -> new/matched id
    const srcMap = new Map();
    const newCats = [];
    const newSrcs = [];
    const srcFixes = []; // fresh account: matched sources take the backup's "received in"
    const srcDiffers = []; // account with data: matched sources keep their own "received in" (names listed in the result)
    const catFixes = []; // restoring settings: matched categories / accounts take the backup's details
    const acctFixes = [];
    let catOrder = existingCats.reduce((m, c) => Math.max(m, c.order + 1), 0);
    let srcOrder = existingSrcs.reduce((m, s) => Math.max(m, s.order + 1), 0);

    lists.categories.forEach((c, i) => {
        const name = String(c?.name || c?.names?.en || c?.names?.bn || "").trim().slice(0, 60);
        if (!name || !c._id) return;
        const hit = catByName.get(low(name));
        if (hit) {
            if (applySettings) {
                const set = { isActive: c.isActive !== false, isFocus: !!c.isFocus, monthlyBudget: Math.max(Number(c.monthlyBudget) || 0, 0) };
                if (c.color) set.color = String(c.color).slice(0, 20);
                if (Number.isFinite(c.order)) set.order = c.order;
                catFixes.push({ _id: hit._id, set });
            }
            return catMap.set(String(c._id), hit._id);
        }
        const doc = {
            _id: newId(),
            userId,
            name,
            names: { en: String(c.names?.en || "").slice(0, 60), bn: String(c.names?.bn || "").slice(0, 60) },
            color: String(c.color || "#7F7F7F").slice(0, 20),
            icon: String(c.icon || "").slice(0, 40),
            order: !wipe ? catOrder++ : Number.isFinite(c.order) ? c.order : i,
            isActive: c.isActive !== false,
            isFocus: !!c.isFocus,
            monthlyBudget: Math.max(Number(c.monthlyBudget) || 0, 0),
        };
        catMap.set(String(c._id), doc._id);
        catByName.set(low(name), doc);
        newCats.push(doc);
    });

    lists.incomeSources.forEach((s, i) => {
        const name = String(s?.name || s?.names?.en || s?.names?.bn || "").trim().slice(0, 60);
        const kind = s?.kind === "inflow" ? "inflow" : "income";
        if (!name || !s._id) return;
        const receivedIn = s.receivedIn === "bank" ? "bank" : s.receivedIn === "wallet" || kind === "inflow" ? "wallet" : "bank";
        const hit = srcByName.get(`${kind}|${low(name)}`);
        if (hit) {
            srcMap.set(String(s._id), hit._id);
            if (applySettings) {
                const set = { receivedIn, isActive: s.isActive !== false };
                if (s.color) set.color = String(s.color).slice(0, 20);
                if (Number.isFinite(s.order)) set.order = s.order;
                srcFixes.push({ _id: hit._id, set });
            } else if (hit.receivedIn !== receivedIn) srcDiffers.push(name);
            return;
        }
        const doc = {
            _id: newId(),
            userId,
            name,
            names: { en: String(s.names?.en || "").slice(0, 60), bn: String(s.names?.bn || "").slice(0, 60) },
            kind,
            receivedIn,
            color: String(s.color || "#7F7F7F").slice(0, 20),
            group: ["earned", "family", "savings", "loan", "other"].includes(s.group) ? s.group : "other",
            countsAsIncome: kind === "income",
            order: !wipe ? srcOrder++ : Number.isFinite(s.order) ? s.order : i,
            isActive: s.isActive !== false,
        };
        srcMap.set(String(s._id), doc._id);
        srcByName.set(`${kind}|${low(name)}`, doc);
        newSrcs.push(doc);
    });

    // extra accounts (bKash ...): matched by name when merging
    const existingAccts = await present(Account, kept.accounts);
    const acctByName = new Map(existingAccts.map((a) => [low(a.name), a]));
    const acctMap = new Map();
    const newAccts = [];
    let acctOrder = existingAccts.reduce((m, a) => Math.max(m, a.order + 1), 0);
    lists.accounts.forEach((a, i) => {
        const name = String(a?.name || a?.names?.en || a?.names?.bn || "").trim().slice(0, 60);
        if (!name || !a._id) return;
        const hit = acctByName.get(low(name));
        if (hit) {
            if (applySettings && hit.kind !== "family") {
                const set = { openingBalance: Number(a.openingBalance) || 0, isActive: a.isActive !== false };
                if (a.color) set.color = String(a.color).slice(0, 20);
                if (Number.isFinite(a.order)) set.order = a.order;
                acctFixes.push({ _id: hit._id, set });
            }
            return acctMap.set(String(a._id), hit._id);
        }
        const doc = {
            _id: newId(),
            userId,
            name,
            names: { en: String(a.names?.en || "").slice(0, 60), bn: String(a.names?.bn || "").slice(0, 60) },
            kind: ["mobile", "bank", "cash", "card", "other"].includes(a.kind) ? a.kind : "other",
            color: String(a.color || "#7F7F7F").slice(0, 20),
            openingBalance: Number(a.openingBalance) || 0,
            order: !wipe ? acctOrder++ : Number.isFinite(a.order) ? a.order : i,
            isActive: a.isActive !== false,
        };
        acctMap.set(String(a._id), doc._id);
        acctByName.set(low(name), doc);
        newAccts.push(doc);
    });
    const placeOf = (v) => (v === "wallet" || v === "bank" ? v : acctMap.has(String(v)) ? String(acctMap.get(String(v))) : "");

    let skippedBad = 0;
    const entryDocs = [];
    lists.entries.forEach((e) => {
        const amount = Number(e?.amount);
        if (!e || !ENTRY_TYPES.includes(e.type) || !isValidDateKey(e.dateKey) || !Number.isFinite(amount) || amount === 0) {
            skippedBad += 1;
            return;
        }
        const doc = {
            userId,
            type: e.type,
            dateKey: e.dateKey,
            description: String(e.description || "").trim().slice(0, 200),
            amount,
            note: String(e.note || "").trim().slice(0, 500),
            tags: Array.isArray(e.tags) ? e.tags.map((t) => String(t).slice(0, 30)).slice(0, 10) : [],
            paymentMethod: String(e.paymentMethod || "").slice(0, 40),
            person: String(e.person || "").trim().slice(0, 80),
            createdAt: asDate(e.createdAt),
            updatedAt: asDate(e.updatedAt),
        };
        if (e.type === "transfer") {
            doc.fromAccount = placeOf(e.fromAccount);
            doc.toAccount = placeOf(e.toAccount);
            if (!doc.fromAccount || !doc.toAccount || doc.fromAccount === doc.toAccount) {
                skippedBad += 1;
                return;
            }
        } else if (e.accountId) {
            if (!acctMap.has(String(e.accountId))) {
                skippedBad += 1;
                return;
            }
            doc.accountId = acctMap.get(String(e.accountId));
        }
        if (e.type === "expense" && !doc.accountId && e.fromBank === true) doc.fromBank = true;
        if (e.categoryId && catMap.has(String(e.categoryId))) doc.categoryId = catMap.get(String(e.categoryId));
        if (e.sourceId && srcMap.has(String(e.sourceId))) doc.sourceId = srcMap.get(String(e.sourceId));
        entryDocs.push(doc);
    });

    // skip entries that are already here (same rule as the Excel import)
    let skippedDup = 0;
    let toInsert = entryDocs;
    if (entryDocs.length) {
        const dates = entryDocs.map((d) => d.dateKey).sort();
        // only entries that will survive the delete step count as "already here"
        const survivors = wipe ? { familyKind: { $exists: true } } : {};
        const replaced = mode === "replacePeriod" ? { $or: [{ familyKind: { $exists: true } }, { dateKey: { $lt: range.from } }, { dateKey: { $gt: range.to } }] } : {};
        const existing = await Entry.find({ userId, deletedAt: null, dateKey: { $gte: dates[0], $lte: dates[dates.length - 1] }, ...survivors, ...replaced })
            .select("type dateKey categoryId sourceId accountId fromBank fromAccount toAccount description amount person")
            .lean();
        const keyOf = (d) => [d.type, d.dateKey, d.amount, low(d.description), String(d.categoryId || d.sourceId || ""), String(d.accountId || ""), d.fromBank ? "bank" : "", String(d.fromAccount || ""), String(d.toAccount || ""), low(d.person)].join("|");
        const seen = {};
        existing.forEach((d) => {
            const k = keyOf(d);
            seen[k] = (seen[k] || 0) + 1;
        });
        toInsert = entryDocs.filter((d) => {
            const k = keyOf(d);
            if (seen[k] > 0) {
                seen[k] -= 1;
                skippedDup += 1;
                return false;
            }
            return true;
        });
    }

    const monthDocs = lists.monthlyRecords
        .filter((m) => m && MONTH_RE.test(m.monthKey || ""))
        .map((m) => ({
            userId,
            monthKey: m.monthKey,
            adjustment: { amount: Number(m.adjustment?.amount) || 0, note: String(m.adjustment?.note || "").slice(0, 200) },
            bankAdjustment: { amount: Number(m.bankAdjustment?.amount) || 0, note: String(m.bankAdjustment?.note || "").slice(0, 200) },
            salary: Math.max(Number(m.salary) || 0, 0),
            cashCount: {
                notes: m.cashCount?.notes && typeof m.cashCount.notes === "object" ? m.cashCount.notes : {},
                coins: Math.max(Number(m.cashCount?.coins) || 0, 0),
            },
        }));

    const ruleKey = (r) => [r.type, String(r.categoryId || r.sourceId || ""), low(r.description), Number(r.amount), r.dayOfMonth].join("|");
    const haveRules = new Set(wipe || !applySettings ? [] : (await RecurringEntry.find({ userId }).lean()).map(ruleKey));
    let ruleDocs = !applySettings
        ? []
        : lists.recurringEntries
              .filter((r) => r && ["expense", "income", "withdrawal", "inflow"].includes(r.type) && MONTH_RE.test(r.startMonth || "") && Number.isFinite(Number(r.amount)) && Number(r.amount) !== 0)
              .map((r) => ({
                  userId,
                  type: r.type,
                  categoryId: r.type === "expense" ? catMap.get(String(r.categoryId)) : undefined,
                  sourceId: r.type === "income" || r.type === "inflow" ? srcMap.get(String(r.sourceId)) : undefined,
                  description: String(r.description || "").slice(0, 200),
                  amount: Number(r.amount),
                  dayOfMonth: Math.min(Math.max(parseInt(r.dayOfMonth, 10) || 1, 1), 31),
                  startMonth: r.startMonth,
                  endMonth: MONTH_RE.test(r.endMonth || "") ? r.endMonth : "",
                  isActive: r.isActive !== false,
                  lastDateKey: isValidDateKey(r.lastDateKey) ? r.lastDateKey : "",
              }))
              .filter((r) => (r.type === "expense" ? r.categoryId : r.type === "withdrawal" ? true : r.sourceId));
    ruleDocs = ruleDocs.filter((r) => !haveRules.has(ruleKey(r)));

    // ---------- 2. write (one transaction)
    const counts = await atomic(async (session) => {
        const opt = session ? { session } : {};
        if (wipe) {
            // one after another: a transaction must not run parallel operations
            await Entry.deleteMany({ userId, familyKind: { $exists: false } }, opt);
            for (const Model of [MonthlyRecord, RecurringEntry, EntryHistory]) await Model.deleteMany({ userId }, opt);
            await Category.deleteMany({ userId, _id: { $nin: kept.categories } }, opt);
            await IncomeSource.deleteMany({ userId, _id: { $nin: kept.incomeSources } }, opt);
            await Account.deleteMany({ userId, _id: { $nin: kept.accounts } }, opt);
        }
        if (mode === "replacePeriod") {
            await Entry.deleteMany({ userId, dateKey: { $gte: range.from, $lte: range.to }, familyKind: { $exists: false } }, opt);
        }
        if (newCats.length) await Category.insertMany(newCats, opt);
        if (newSrcs.length) await IncomeSource.insertMany(newSrcs, opt);
        for (const f of catFixes) await Category.updateOne({ _id: f._id, userId }, { $set: f.set }, opt);
        for (const f of srcFixes) await IncomeSource.updateOne({ _id: f._id, userId }, { $set: f.set }, opt);
        for (const f of acctFixes) await Account.updateOne({ _id: f._id, userId }, { $set: f.set }, opt);
        if (newAccts.length) await Account.insertMany(newAccts, opt);
        for (let i = 0; i < toInsert.length; i += 1000) await Entry.insertMany(toInsert.slice(i, i + 1000), opt);
        if (ruleDocs.length) await RecurringEntry.insertMany(ruleDocs, opt);

        let months = 0;
        if (monthDocs.length) {
            const ops = monthDocs.map((m) => {
                const { userId: u, monthKey, ...fields } = m;
                // replace / fresh account: overwrite. merge into an account with data: only fill months that have no record yet.
                return { updateOne: { filter: { userId: u, monthKey }, update: overwriteMonths ? { $set: fields } : { $setOnInsert: fields }, upsert: true } };
            });
            const r = await MonthlyRecord.bulkWrite(ops, opt);
            months = (r.upsertedCount || 0) + (overwriteMonths ? r.modifiedCount || 0 : 0);
        }

        if (applySettings && backup.settings && typeof backup.settings === "object") {
            let settings = await Settings.findOne({ userId }).session(session);
            if (!settings) settings = new Settings({ userId });
            SETTINGS_KEYS.forEach((key) => {
                let value = backup.settings[key];
                if (value === undefined) return;
                if (key === "focusCategoryIds") value = (Array.isArray(value) ? value : []).map((id) => catMap.get(String(id))).filter(Boolean);
                settings.set(key, value);
            });
            await settings.save(opt);
        }
        if (applySettings && backup.dashboardLayout && Array.isArray(backup.dashboardLayout.widgets)) {
            await DashboardLayout.updateOne({ userId }, { $set: { widgets: backup.dashboardLayout.widgets.slice(0, 40) } }, { upsert: true, ...opt });
        }
        return { months };
    });

    res.status(201).json({
        success: true,
        data: {
            mode,
            categories: newCats.length,
            incomeSources: newSrcs.length,
            accounts: newAccts.length,
            entries: toInsert.length,
            skippedDuplicates: skippedDup,
            skippedInvalid: skippedBad,
            monthRecords: counts.months,
            recurringEntries: ruleDocs.length,
            settingsRestored: applySettings && !!backup.settings,
            sourcesWithOtherReceivedIn: srcDiffers,
        },
    });
});

module.exports = { restore };
