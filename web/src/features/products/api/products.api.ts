import { apiClient } from "../../../lib/api-client";
import type { ApplyProductSizeTemplateResult, CreateProductInput, Product, ProductMaterialRequirement, ProductSize, ProductSizeMaterialRequirement, ProductSizeTemplate } from "../types/product.types";
import { fetchCsrfToken } from "../../auth/api/auth.api";

export const productsApi = {
  getAll(): Promise<Product[]> {
    return apiClient.get<Product[]>("/api/products");
  },

  create(input: CreateProductInput): Promise<Product> {
    return apiClient.post<Product>("/api/products", input);
  },
  getRequirements(productId: string): Promise<ProductMaterialRequirement[]> {
    return apiClient.get<ProductMaterialRequirement[]>(`/api/products/${encodeURIComponent(productId)}/material-requirements`);
  },

  getSizes(productId: string): Promise<ProductSize[]> {
    return apiClient.get<ProductSize[]>(`/api/products/${encodeURIComponent(productId)}/sizes`);
  },
  getSizeTemplates(): Promise<ProductSizeTemplate[]> {
    return apiClient.get<ProductSizeTemplate[]>("/api/products/size-templates");
  },
  createSize(productId: string, input: { label: string; sortOrder?: number }): Promise<ProductSize> {
    return apiClient.post<ProductSize>(`/api/products/${encodeURIComponent(productId)}/sizes`, input);
  },
  updateSize(productId: string, sizeId: string, input: { label?: string; sortOrder?: number; isActive?: boolean }): Promise<ProductSize> {
    return apiClient.patch<ProductSize>(`/api/products/${encodeURIComponent(productId)}/sizes/${encodeURIComponent(sizeId)}`, input);
  },
  deleteSize(productId: string, sizeId: string): Promise<{ deleted: boolean }> {
    return apiClient.delete<{ deleted: boolean }>(`/api/products/${encodeURIComponent(productId)}/sizes/${encodeURIComponent(sizeId)}`);
  },
  applySizeTemplate(productId: string, templateId: string, entryIds: string[]): Promise<ApplyProductSizeTemplateResult> {
    return apiClient.post<ApplyProductSizeTemplateResult>(`/api/products/${encodeURIComponent(productId)}/sizes/apply-template`, { templateId, entryIds });
  },
  getSizeRequirements(productId: string, sizeId: string): Promise<ProductSizeMaterialRequirement[]> {
    return apiClient.get<ProductSizeMaterialRequirement[]>(`/api/products/${encodeURIComponent(productId)}/sizes/${encodeURIComponent(sizeId)}/material-requirements`);
  },
  addSizeRequirement(productId: string, sizeId: string, input: { materialId: string; quantityPerUnit: string }): Promise<ProductSizeMaterialRequirement[]> {
    return apiClient.post<ProductSizeMaterialRequirement[]>(`/api/products/${encodeURIComponent(productId)}/sizes/${encodeURIComponent(sizeId)}/material-requirements`, { requirements: [input] });
  },
  updateSizeRequirement(productId: string, sizeId: string, requirementId: string, quantityPerUnit: string): Promise<ProductSizeMaterialRequirement> {
    return apiClient.patch<ProductSizeMaterialRequirement>(`/api/products/${encodeURIComponent(productId)}/sizes/${encodeURIComponent(sizeId)}/material-requirements/${encodeURIComponent(requirementId)}`, { quantityPerUnit });
  },
  removeSizeRequirement(productId: string, sizeId: string, requirementId: string): Promise<{ removed: boolean }> {
    return apiClient.delete<{ removed: boolean }>(`/api/products/${encodeURIComponent(productId)}/sizes/${encodeURIComponent(sizeId)}/material-requirements/${encodeURIComponent(requirementId)}`);
  },
  async addRequirement(productId: string, input: { materialId: string; quantityPerUnit: string }): Promise<ProductMaterialRequirement> {
    const token = await fetchCsrfToken();
    return apiClient.post<ProductMaterialRequirement>(`/api/products/${encodeURIComponent(productId)}/material-requirements`, input, { headers: { "X-CSRF-Token": token } });
  },
  async updateRequirement(productId: string, requirementId: string, quantityPerUnit: string): Promise<ProductMaterialRequirement> {
    const token = await fetchCsrfToken();
    return apiClient.patch<ProductMaterialRequirement>(`/api/products/${encodeURIComponent(productId)}/material-requirements/${encodeURIComponent(requirementId)}`, { quantityPerUnit }, { headers: { "X-CSRF-Token": token } });
  },
  async removeRequirement(productId: string, requirementId: string): Promise<{ removed: boolean }> {
    const token = await fetchCsrfToken();
    return apiClient.delete<{ removed: boolean }>(`/api/products/${encodeURIComponent(productId)}/material-requirements/${encodeURIComponent(requirementId)}`, { headers: { "X-CSRF-Token": token } });
  },
};
