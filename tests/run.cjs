// node:test executes these serially in one process, including on Windows hosts
// where spawning test workers is restricted.
require("./security.test.cjs");
require("./media-cleanup.test.cjs");
require("./class-metrics.test.cjs");
require("./chat-dashboard.test.cjs");
require("./guardian-invitation.test.cjs");
require("./parent-student-access.test.cjs");
require("./administrator-delete.test.cjs");
require("./school-user-delete.test.cjs");
require("./teacher-tools.test.cjs");
require("./admin-workspace.test.cjs");
require("./school-import.test.cjs");
require("./school-district.test.cjs");
require("./dashboard-isolation.test.cjs");
require("./role-access.test.cjs");
require("./call-record-access.test.cjs");
require("./child-progress.test.cjs");
require("./message-validation.test.cjs");
require("./notification-preferences.test.cjs");
require("./media-delivery.test.cjs");
require("./student-quiz-status.test.cjs");
require("./client-feedback.test.cjs");
require("./gradebook-classes.test.cjs");
require("./scan-feed-results.test.cjs");
