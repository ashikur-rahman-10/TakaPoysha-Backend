const DashboardLayout = require("../models/DashboardLayout");
const asyncHandler = require("../utils/asyncHandler");

// GET /api/dashboard-layout -> { widgets } or null (the app then uses its default layout)
const get = asyncHandler(async (req, res) => {
    const layout = await DashboardLayout.findOne({ userId: req.user._id }).lean();
    res.json({ success: true, data: layout ? { widgets: layout.widgets } : null });
});

// PUT /api/dashboard-layout  { widgets: [{ id, type, w, config }] }   (widgets: [] resets to default)
const put = asyncHandler(async (req, res) => {
    const widgets = req.body?.widgets;
    if (!Array.isArray(widgets) || widgets.length > 40) {
        return res.status(400).json({ success: false, message: "widgets must be a list (max 40)" });
    }
    const clean = widgets.map((w, i) => ({
        id: String(w.id || `w${i}`).slice(0, 60),
        type: String(w.type || "").slice(0, 40),
        w: Math.min(Math.max(parseInt(w.w, 10) || 2, 1), 4),
        config: w.config && typeof w.config === "object" ? JSON.parse(JSON.stringify(w.config).slice(0, 2000)) : {},
    }));
    if (clean.some((w) => !w.type)) return res.status(400).json({ success: false, message: "Every widget needs a type" });

    if (clean.length === 0) {
        await DashboardLayout.deleteOne({ userId: req.user._id });
        return res.json({ success: true, data: null });
    }
    const layout = await DashboardLayout.findOneAndUpdate(
        { userId: req.user._id },
        { $set: { widgets: clean } },
        { upsert: true, new: true, runValidators: true, setDefaultsOnInsert: true }
    ).lean();
    res.json({ success: true, data: { widgets: layout.widgets } });
});

module.exports = { get, put };
