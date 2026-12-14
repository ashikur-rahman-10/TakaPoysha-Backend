const Category = require("../models/Category");
const makeCrud = require("./crudFactory");

module.exports = makeCrud({
    Model: Category,
    refField: "categoryId",
    label: "Category",
    allowed: ["name", "names", "color", "icon", "isActive", "isFocus", "monthlyBudget"],
});
