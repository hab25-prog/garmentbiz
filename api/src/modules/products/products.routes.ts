import { Router } from "express";
import {
  createProductMaterialRequirementController,
  addProductSizeRequirementsController,
  createProductSizeController,
  createProductController,
  applyProductSizeTemplateController,
  deleteProductSizeController,
  listProductSizeTemplatesController,
  listProductSizesController,
  listProductSizeRequirementsController,
  getProductMaterialRequirementsController,
  getProductsController,
  removeProductMaterialRequirementController,
  updateProductMaterialRequirementController,
  updateProductSizeController,
  updateProductSizeRequirementController,
  removeProductSizeRequirementController,
} from "./products.controller.js";
import {
  authenticate,
  requireActiveBusinessMembership,
  requireCsrf,
} from "../../middleware/auth.middleware.js";
import { requirePermission } from "../../middleware/authorization.middleware.js";

const router = Router();

router.use(authenticate, requireActiveBusinessMembership);

router.get("/size-templates", requirePermission("products.read"), listProductSizeTemplatesController);
router.post("/", requirePermission("products.manage"), requireCsrf, createProductController);
router.get("/", requirePermission("products.read"), getProductsController);
router.get("/:productId/sizes", requirePermission("products.read"), listProductSizesController);
router.post("/:productId/sizes/apply-template", requirePermission("products.manage"), requireCsrf, applyProductSizeTemplateController);
router.post("/:productId/sizes", requirePermission("products.manage"), requireCsrf, createProductSizeController);
router.patch("/:productId/sizes/:sizeId", requirePermission("products.manage"), requireCsrf, updateProductSizeController);
router.delete("/:productId/sizes/:sizeId", requirePermission("products.manage"), requireCsrf, deleteProductSizeController);
router.get("/:productId/sizes/:sizeId/material-requirements", requirePermission("products.read"), listProductSizeRequirementsController);
router.post("/:productId/sizes/:sizeId/material-requirements", requirePermission("products.bom.manage"), requireCsrf, addProductSizeRequirementsController);
router.patch("/:productId/sizes/:sizeId/material-requirements/:requirementId", requirePermission("products.bom.manage"), requireCsrf, updateProductSizeRequirementController);
router.delete("/:productId/sizes/:sizeId/material-requirements/:requirementId", requirePermission("products.bom.manage"), requireCsrf, removeProductSizeRequirementController);
router.get("/:productId/material-requirements", requirePermission("products.read"), getProductMaterialRequirementsController);
router.post("/:productId/material-requirements", requirePermission("products.bom.manage"), requireCsrf, createProductMaterialRequirementController);
router.patch("/:productId/material-requirements/:requirementId", requirePermission("products.bom.manage"), requireCsrf, updateProductMaterialRequirementController);
router.delete("/:productId/material-requirements/:requirementId", requirePermission("products.bom.manage"), requireCsrf, removeProductMaterialRequirementController);

export default router;
