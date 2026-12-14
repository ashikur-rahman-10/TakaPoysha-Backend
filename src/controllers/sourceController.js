const IncomeSource = require("../models/IncomeSource");
const makeCrud = require("./crudFactory");

module.exports = makeCrud({
    Model: IncomeSource,
    refField: "sourceId",
    label: "Income source",
    allowed: ["name", "names", "color", "kind", "group", "receivedIn", "isActive"],
});
