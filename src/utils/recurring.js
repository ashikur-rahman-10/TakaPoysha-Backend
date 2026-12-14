const RecurringEntry = require("../models/RecurringEntry");
const Entry = require("../models/Entry");
const Category = require("../models/Category");
const IncomeSource = require("../models/IncomeSource");
const Settings = require("../models/Settings");

const pad = (n) => String(n).padStart(2, "0");
const MAX_BACK_MONTHS = 36;

const todayKeyIn = (timeZone = "Asia/Dhaka") => {
    try {
        return new Intl.DateTimeFormat("en-CA", { timeZone, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date());
    } catch (err) {
        return new Date().toISOString().slice(0, 10);
    }
};

const daysIn = (y, m) => new Date(y, m, 0).getDate();

const shiftMonth = (monthKey, delta) => {
    const [y, m] = monthKey.split("-").map(Number);
    const d = new Date(y, m - 1 + delta, 1);
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}`;
};

// Dates (YYYY-MM-DD) a rule should have produced up to `today` and not produced yet.
const dueDates = (rule, today) => {
    const todayMonth = today.slice(0, 7);
    let month = rule.startMonth > shiftMonth(todayMonth, -MAX_BACK_MONTHS) ? rule.startMonth : shiftMonth(todayMonth, -MAX_BACK_MONTHS);
    const last = rule.endMonth && rule.endMonth < todayMonth ? rule.endMonth : todayMonth;
    const out = [];
    while (month <= last) {
        const [y, m] = month.split("-").map(Number);
        const date = `${month}-${pad(Math.min(rule.dayOfMonth || 1, daysIn(y, m)))}`;
        if (date <= today && date > (rule.lastDateKey || "")) out.push(date);
        month = shiftMonth(month, 1);
    }
    return out;
};

// Creates the entries that are due. Safe to call often: it only writes when something is due,
// and the unique index (userId, recurringId, dateKey) stops duplicates if two calls run together.
const runRecurring = async (userId) => {
    const rules = await RecurringEntry.find({ userId, isActive: true }).lean();
    if (!rules.length) return 0;
    const settings = await Settings.findOne({ userId }).select("timezone").lean();
    const today = todayKeyIn(settings?.timezone);

    const pending = rules.map((r) => ({ rule: r, dates: dueDates(r, today) })).filter((x) => x.dates.length);
    if (!pending.length) return 0;

    const [cats, srcs] = await Promise.all([Category.find({ userId }).select("_id").lean(), IncomeSource.find({ userId }).select("_id").lean()]);
    const okIds = new Set([...cats, ...srcs].map((x) => String(x._id)));

    let created = 0;
    for (const { rule, dates } of pending) {
        const ref = rule.type === "expense" ? rule.categoryId : rule.sourceId;
        const needsRef = rule.type === "expense" || rule.type === "income" || rule.type === "inflow";
        if (needsRef && !(ref && okIds.has(String(ref)))) continue; // category / source was deleted: skip the rule
        const docs = dates.map((dateKey) => ({
            userId,
            type: rule.type,
            dateKey,
            description: rule.description,
            amount: rule.amount,
            recurringId: rule._id,
            ...(needsRef ? { [rule.type === "expense" ? "categoryId" : "sourceId"]: ref } : {}),
        }));
        try {
            const res = await Entry.insertMany(docs, { ordered: false });
            created += res.length;
        } catch (err) {
            if (err.code !== 11000 && !err.writeErrors) throw err; // duplicates are fine, anything else is not
            created += err.insertedDocs ? err.insertedDocs.length : 0;
        }
        await RecurringEntry.updateOne({ _id: rule._id }, { $set: { lastDateKey: dates[dates.length - 1] } });
    }
    return created;
};

module.exports = { runRecurring, dueDates, todayKeyIn, shiftMonth };
