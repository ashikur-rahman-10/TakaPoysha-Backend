const Entry = require("../models/Entry");
const Category = require("../models/Category");
const IncomeSource = require("../models/IncomeSource");
const Account = require("../models/Account");
const MonthlyRecord = require("../models/MonthlyRecord");
const Settings = require("../models/Settings");
const RecurringEntry = require("../models/RecurringEntry");
const DashboardLayout = require("../models/DashboardLayout");
const asyncHandler = require("../utils/asyncHandler");

// GET /api/export/all -> everything of this user as JSON (backup)
const exportAll = asyncHandler(async (req, res) => {
    const userId = req.user._id;
    const [settings, categories, incomeSources, accounts, entries, monthlyRecords, recurringEntries, layout] = await Promise.all([
        Settings.findOne({ userId }).lean(),
        Category.find({ userId }).sort({ order: 1 }).lean(),
        IncomeSource.find({ userId }).sort({ order: 1 }).lean(),
        Account.find({ userId }).sort({ order: 1 }).lean(),
        Entry.find({ userId, deletedAt: null }).sort({ dateKey: 1, createdAt: 1 }).lean(),
        MonthlyRecord.find({ userId }).sort({ monthKey: 1 }).lean(),
        RecurringEntry.find({ userId }).lean(),
        DashboardLayout.findOne({ userId }).lean(),
    ]);
    res.json({
        success: true,
        data: {
            app: "TakaPoysha",
            version: 2,
            exportedAt: new Date().toISOString(),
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
