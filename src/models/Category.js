const mongoose = require("mongoose");

const categorySchema = new mongoose.Schema(
    {
        userId: { type: mongoose.Schema.Types.ObjectId, ref: "User", required: true },
        name: { type: String, required: true, trim: true, maxlength: 60 }, // main name (English if given)
        names: {
            en: { type: String, trim: true, default: "", maxlength: 60 },
            bn: { type: String, trim: true, default: "", maxlength: 60 },
        },
        color: { type: String, default: "#7F7F7F" },
        icon: { type: String, default: "" },
        order: { type: Number, default: 0 },
        isActive: { type: Boolean, default: true },
        isFocus: { type: Boolean, default: false },
        monthlyBudget: { type: Number, default: 0, min: 0 },
    },
    { timestamps: true }
);

categorySchema.index({ userId: 1, name: 1 }, { unique: true });

module.exports = mongoose.model("Category", categorySchema);
