const Account = require("../models/Account");
const asyncHandler = require("../utils/asyncHandler");
const { getMonthReport, getRangeReport, getStatement, getAccountStatement } = require("../services/reportService");
const { isObjectId } = require("../utils/helpers");
const { runRecurring } = require("../utils/recurring");

const MONTH_RE = /^\d{4}-(0[1-9]|1[0-2])$/;

// GET /api/reports/month?month=2026-11
const month = asyncHandler(async (req, res) => {
    const monthKey = req.query.month;
    if (!MONTH_RE.test(monthKey || "")) {
        return res.status(400).json({ success: false, message: "month must look like 2026-11" });
    }
    await runRecurring(req.user._id); // makes sure this month's recurring entries exist
    const data = await getMonthReport(req.user._id, monthKey);
    res.json({ success: true, data });
});

// GET /api/reports/range?fromMonth=2026-01&toMonth=2026-11   (max 36 months)
const range = asyncHandler(async (req, res) => {
    const { fromMonth, toMonth } = req.query;
    if (!MONTH_RE.test(fromMonth || "") || !MONTH_RE.test(toMonth || "") || fromMonth > toMonth) {
        return res.status(400).json({ success: false, message: "fromMonth and toMonth must look like 2026-01, and fromMonth must not be after toMonth" });
    }
    await runRecurring(req.user._id);
    const data = await getRangeReport(req.user._id, fromMonth, toMonth);
    res.json({ success: true, data });
});

// GET /api/reports/year?year=2026
const year = asyncHandler(async (req, res) => {
    const y = parseInt(req.query.year, 10);
    if (!y || y < 2000 || y > 2100) return res.status(400).json({ success: false, message: "Invalid year" });
    await runRecurring(req.user._id);
    const data = await getRangeReport(req.user._id, `${y}-01`, `${y}-12`);
    res.json({ success: true, data });
});

// GET /api/reports/statement?fromMonth=&toMonth=&kind=income|inflow|withdrawal|expense|focus&categoryId=
const statement = asyncHandler(async (req, res) => {
    const { fromMonth, toMonth, kind, categoryId } = req.query;
    if (!MONTH_RE.test(fromMonth || "") || !MONTH_RE.test(toMonth || "") || fromMonth > toMonth) {
        return res.status(400).json({ success: false, message: "fromMonth and toMonth must look like 2026-01" });
    }
    if (kind === "account") {
        const account = isObjectId(req.query.accountId) ? await Account.findOne({ _id: req.query.accountId, userId: req.user._id }).lean() : null;
        if (!account) return res.status(404).json({ success: false, message: "Account not found" });
        return res.json({ success: true, data: await getAccountStatement(req.user._id, fromMonth, toMonth, account) });
    }
    if (!["income", "inflow", "withdrawal", "expense", "focus", "loan"].includes(kind)) {
        return res.status(400).json({ success: false, message: "Invalid kind" });
    }
    if (kind === "focus" && !isObjectId(categoryId)) return res.status(400).json({ success: false, message: "categoryId required" });
    const data = await getStatement(req.user._id, fromMonth, toMonth, kind, categoryId);
    res.json({ success: true, data });
});

module.exports = { month, range, year, statement, MONTH_RE };
