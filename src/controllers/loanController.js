const Entry = require("../models/Entry");
const asyncHandler = require("../utils/asyncHandler");

const LOAN_TYPES = ["lend", "repay_in", "borrow", "repay_out"];

// GET /api/loans -> every person with what was given, paid back, borrowed and repaid, plus the loan history.
//   owed to me  = lent - paid back to me
//   I owe       = borrowed - I paid back
//   balance > 0: this person owes me.   balance < 0: I owe this person.
const list = asyncHandler(async (req, res) => {
    const entries = await Entry.find({ userId: req.user._id, deletedAt: null, type: { $in: LOAN_TYPES } })
        .sort({ dateKey: 1, createdAt: 1 })
        .limit(5000)
        .lean();

    const people = {};
    entries.forEach((e) => {
        const key = e.person.trim().toLowerCase();
        const p = (people[key] = people[key] || { key, person: e.person, lend: 0, repay_in: 0, borrow: 0, repay_out: 0, lastDate: "", items: [] });
        p[e.type] += e.amount;
        p.lastDate = e.dateKey > p.lastDate ? e.dateKey : p.lastDate;
        p.items.push({ _id: e._id, type: e.type, dateKey: e.dateKey, amount: e.amount, description: e.description });
    });

    const rows = Object.values(people).map((p) => ({ ...p, balance: p.lend - p.repay_in - (p.borrow - p.repay_out) }));
    rows.sort((a, b) => Math.abs(b.balance) - Math.abs(a.balance));
    const receivable = rows.reduce((s, p) => s + (p.balance > 0 ? p.balance : 0), 0);
    const payable = rows.reduce((s, p) => s + (p.balance < 0 ? -p.balance : 0), 0);

    res.json({ success: true, data: { people: rows, receivable, payable } });
});

module.exports = { list };
