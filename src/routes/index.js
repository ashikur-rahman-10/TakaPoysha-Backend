const express = require("express");
const auth = require("../middleware/auth");
const authController = require("../controllers/authController");
const settingsController = require("../controllers/settingsController");
const categoryController = require("../controllers/categoryController");
const sourceController = require("../controllers/sourceController");
const accountController = require("../controllers/accountController");
const entryController = require("../controllers/entryController");
const reportController = require("../controllers/reportController");
const monthController = require("../controllers/monthController");
const dashboardController = require("../controllers/dashboardController");
const exportController = require("../controllers/exportController");
const loanController = require("../controllers/loanController");
const recurringController = require("../controllers/recurringController");
const restoreController = require("../controllers/restoreController");

const familyController = require("../controllers/familyController");

const router = express.Router();

router.use(auth); // every route below needs a valid Firebase login

router.post("/auth/sync", authController.sync);
router.delete("/auth/account", authController.deleteAccount);

router.get("/family", familyController.overview);
router.post("/family/invite", familyController.invite);
router.delete("/family/actions/:group", familyController.undo);
router.post("/family/:id/accept", familyController.accept);
router.post("/family/:id/give", familyController.give);
router.post("/family/:id/return", familyController.giveBack);
router.delete("/family/:id", familyController.end);

router.get("/settings", settingsController.getSettings);
router.put("/settings", settingsController.updateSettings);

const crudRoutes = (path, c) => {
    router.get(path, c.list);
    router.post(path, c.create);
    router.put(`${path}/reorder`, c.reorder);
    router.post(`${path}/merge`, c.merge);
    router.patch(`${path}/:id`, c.update);
    router.delete(`${path}/:id`, c.remove);
};
crudRoutes("/categories", categoryController);
crudRoutes("/income-sources", sourceController);
crudRoutes("/accounts", accountController);

router.get("/entries", entryController.list);
router.get("/entries/suggestions", entryController.suggestions);
router.post("/entries/bulk", entryController.bulkCreate);
router.post("/entries/bulk-update", entryController.bulkUpdate);
router.get("/entries/:id/history", entryController.entryHistory);
router.get("/history", entryController.recentHistory);
router.post("/entries/delete-all", entryController.deleteAll);
router.post("/entries/:id/restore", entryController.restore);
router.patch("/entries/:id", entryController.update);
router.delete("/entries/:id", entryController.remove);

router.get("/reports/month", reportController.month);
router.get("/reports/range", reportController.range);
router.get("/reports/year", reportController.year);
router.get("/reports/statement", reportController.statement);
router.get("/dashboard-layout", dashboardController.get);
router.put("/dashboard-layout", dashboardController.put);
router.post("/restore", restoreController.restore);
router.get("/recurring", recurringController.list);
router.post("/recurring", recurringController.create);
router.post("/recurring/run", recurringController.run);
router.patch("/recurring/:id", recurringController.update);
router.delete("/recurring/:id", recurringController.remove);
router.get("/export/all", exportController.exportAll);
router.get("/loans", loanController.list);
router.get("/months/:monthKey", monthController.get);
router.put("/months/:monthKey", monthController.put);

module.exports = router;
