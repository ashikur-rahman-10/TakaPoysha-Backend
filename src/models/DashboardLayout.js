const mongoose = require("mongoose");

// One saved dashboard layout per user: an ordered list of widgets.
const dashboardLayoutSchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true, unique: true },
        widgets: [
            {
                _id: false,
                id: { type: String, required: true },
                type: { type: String, required: true, maxlength: 40 },
                w: { type: Number, default: 2, min: 1, max: 4 },
                config: { type: mongoose.Schema.Types.Mixed, default: {} },
            },
        ],
    },
    { timestamps: true }
);

module.exports = mongoose.model("DashboardLayout", dashboardLayoutSchema);
