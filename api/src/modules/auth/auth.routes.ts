import { Router } from "express";
import {
  authenticatedCurrentUser,
  getCurrentUserLanguageController,
  getCurrentUserThemeController,
  getCsrfTokenController,
  loginController,
  logoutController,
  refreshController,
  registerController,
  requestRegistrationEmailCodeController,
  resendVerificationController,
  verifyEmailController,
  verifyRegistrationEmailCodeController,
  updateCurrentUserLanguageController,
  updateCurrentUserThemeController,
} from "./auth.controller.js";
import { authenticate, requireActiveBusinessMembership, requireCsrf } from "../../middleware/auth.middleware.js";
import {
  loginRateLimit,
  refreshRateLimit,
  registrationRateLimit,
  registrationEmailCodeRateLimit,
  registrationEmailRequestRateLimit,
  verificationRateLimit,
  verificationResendRateLimit,
} from "./auth.rate-limit.js";

const router = Router();

router.get("/csrf", getCsrfTokenController);
router.post("/registration-email", registrationEmailRequestRateLimit, requireCsrf, requestRegistrationEmailCodeController);
router.post("/registration-email/verify", registrationEmailCodeRateLimit, requireCsrf, verifyRegistrationEmailCodeController);
router.post("/register", registrationRateLimit, requireCsrf, registerController);
router.post("/verify-email", verificationRateLimit, requireCsrf, verifyEmailController);
router.post("/resend-verification", verificationResendRateLimit, requireCsrf, resendVerificationController);
router.post("/login", loginRateLimit, requireCsrf, loginController);
router.post("/refresh", refreshRateLimit, requireCsrf, refreshController);
router.post("/logout", requireCsrf, logoutController);
router.get("/me", authenticatedCurrentUser);
router.get("/me/language", authenticate, requireActiveBusinessMembership, getCurrentUserLanguageController);
router.patch("/me/language", authenticate, requireActiveBusinessMembership, requireCsrf, updateCurrentUserLanguageController);
router.get("/me/theme", authenticate, requireActiveBusinessMembership, getCurrentUserThemeController);
router.patch("/me/theme", authenticate, requireActiveBusinessMembership, requireCsrf, updateCurrentUserThemeController);

export default router;
