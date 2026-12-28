const Entry = require("../models/Entry");
const Category = require("../models/Category");
const IncomeSource = require("../models/IncomeSource");
const Account = require("../models/Account");
const MonthlyRecord = require("../models/MonthlyRecord");
const Settings = require("../models/Settings");
const RecurringEntry = require("../models/RecurringEntry");
const DashboardLayout = require("../models/DashboardLayout");
const asyncHandler = require("../utils/asyncHandler");
const { isValidDateKey } = require("../utils/helpers");

// GET /api/export/all                      -> everything of this user as JSON (backup)
// GET /api/export/all?from=...&to=...      -> entries and month records of that period only (dates "2026-12-01").
//     Settings, categories, sources, accounts and recurring rules are always included.
const exportAll = asyncHandler(async (req, res) => {
    const userId = req.user._id;
    const { from, to } = req.query;
    const partial = from !== undefined || to !== undefined;
    if (partial && !(isValidDateKey(from) && isValidDateKey(to) && from <= to)) {
        return res.status(400).json({ success: false, message: "from and to must be dates like 2026-12-01, from not after to" });
    }
    const inPeriod = partial ? { dateKey: { $gte: from, $lte: to } } : {};
    const inMonths = partial ? { monthKey: { $gte: from.slice(0, 7), $lte: to.slice(0, 7) } } : {};
    const [settings, categories, incomeSources, accounts, entries, monthlyRecords, recurringEntries, layout] = await Promise.all([
        Settings.findOne({ userId }).lean(),
        Category.find({ userId }).sort({ order: 1 }).lean(),
        IncomeSource.find({ userId }).sort({ order: 1 }).lean(),
        Account.find({ userId }).sort({ order: 1 }).lean(),
        Entry.find({ userId, deletedAt: null, ...inPeriod }).sort({ dateKey: 1, createdAt: 1 }).lean(),
        MonthlyRecord.find({ userId, ...inMonths }).sort({ monthKey: 1 }).lean(),
        RecurringEntry.find({ userId }).lean(),
        DashboardLayout.findOne({ userId }).lean(),
    ]);
    res.json({
        success: true,
        data: {
            app: "TakaPoysha",
            version: 2,
            exportedAt: new Date().toISOString(),
            ...(partial ? { range: { from, to } } : {}),
            settings,
            categories,
            incomeSources,
            accounts,
            entries,
            monthlyRecords,
            recurringEntries,
            dashboardLayout: layout ? { widgets: layout.widgets } : null,
        },
    });
});

module.exports = { exportAll };
