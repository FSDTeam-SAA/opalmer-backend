import { Router } from "express";
import { getAllGrades } from "../controllers/allGrades.controller";
import { authorizeTypes, protect } from "../middlewares/auth.middleware";

// "All Grades" table for students (themselves) and parents (linked children).
const router = Router();
router.get("/", protect, authorizeTypes("student", "parent"), getAllGrades);

export default router;
