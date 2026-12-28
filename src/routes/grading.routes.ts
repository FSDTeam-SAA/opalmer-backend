import { gradeDetail, reviewGrade, releaseGrade, scanGrade } from "../controllers/gradeReview.controller";
import { resourceAccess } from "../middlewares/resourceAccess.middleware";
import { Router } from "express";
import gradingController, {
  getSingleStudentGrading,
} from "../controllers/grading.controller";
import { authorizeTypes, authorizeTeacherOrAdmin, protect } from "../middlewares/auth.middleware";
import { scanUpload, upload } from "../middlewares/multer.middleware";
import { getClassGradebook } from "../controllers/gradebook.controller";
import { attachmentUpload } from "../middlewares/attachmentUpload.middleware";
import { MAX_ATTACHMENTS } from "../services/resourceContent.service";

const router = Router();
router.get("/results/:resultId", protect, authorizeTypes("teacher"), gradeDetail);
router.post("/scan", protect, authorizeTypes("teacher"), resourceAccess("grading"), scanUpload.single("image"), scanGrade);
router.patch("/results/:resultId/review", protect, authorizeTeacherOrAdmin, reviewGrade);
router.post("/results/:resultId/release", protect, authorizeTeacherOrAdmin, releaseGrade);

router.post(
  "/sessions",
  protect,
  authorizeTypes("teacher"),
  resourceAccess("grading"), gradingController.createSession,
);

router.get(
  "/sessions",
  protect,
  authorizeTypes("teacher"),
  resourceAccess("grading"), gradingController.listTeacherSessions,
);

router.get(
  "/student/sessions",
  protect,
  authorizeTypes("student"),
  resourceAccess("grading"), gradingController.listStudentSessions,
);

router.get(
  "/student/progress",
  protect,
  authorizeTypes("student"),
  resourceAccess("grading"), gradingController.getStudentProgress,
);

router.get(
  "/child-progress",
  protect,
  authorizeTypes("parent"),
  resourceAccess("grading"), gradingController.getChildProgress,
);

router.get(
  "/sessions/:sessionId/results",
  protect,
  authorizeTypes("teacher"),
  resourceAccess("grading"), gradingController.getSessionResults,
);

router.post(
  "/question-image",
  protect,
  authorizeTypes("teacher"),
  upload.single("image"),
  resourceAccess("grading"), gradingController.uploadQuestionImage,
);

router.post(
  "/sessions/:sessionId/questions",
  protect,
  authorizeTypes("teacher"),
  resourceAccess("grading"), gradingController.upsertQuestions,
);

router.get(
  "/sessions/:sessionId/questions",
  protect,
  authorizeTypes("teacher", "student"),
  resourceAccess("grading"), gradingController.getQuestions,
);

// Assessment attachments: PDF, photos/screenshots (JPG/PNG/HEIC) and Word (DOC/DOCX).
router.post(
  "/sessions/:sessionId/attachments",
  protect,
  authorizeTypes("teacher"),
  attachmentUpload.array("attachments", MAX_ATTACHMENTS),
  resourceAccess("grading"), gradingController.addSessionAttachments,
);

router.delete(
  "/sessions/:sessionId/attachments",
  protect,
  authorizeTypes("teacher"),
  resourceAccess("grading"), gradingController.removeSessionAttachments,
);

router.patch(
  "/sessions/:sessionId/publish",
  protect,
  authorizeTypes("teacher"),
  resourceAccess("grading"), gradingController.publishSession,
);

router.patch(
  "/sessions/:sessionId",
  protect,
  authorizeTypes("teacher"),
  resourceAccess("grading"), gradingController.updateSession,
);

router.get(
  "/sessions/:sessionId",
  protect,
  authorizeTypes("teacher"),
  resourceAccess("grading"), gradingController.getTeacherSession,
);

router.post(
  "/sessions/:sessionId/start",
  protect,
  authorizeTypes("student"),
  resourceAccess("grading"), gradingController.startSession,
);

router.post(
  "/sessions/:sessionId/save-progress",
  protect,
  authorizeTypes("student"),
  resourceAccess("grading"), gradingController.saveProgress,
);

router.post(
  "/sessions/:sessionId/submit",
  protect,
  authorizeTypes("student"),
  resourceAccess("grading"), gradingController.submitSession,
);

router.get("/gradebook/:classId", protect, resourceAccess("grading"), getClassGradebook);

router.get("/:studentId", resourceAccess("grading"), getSingleStudentGrading);

export default router;
