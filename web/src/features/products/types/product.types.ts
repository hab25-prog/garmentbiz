export interface Product {
  id: string;
  businessId: string;
  name: string;
  sku: string;
  description: string | null;
  category: string | null;
  basePrice: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  _count?: { materialRequirements: number };
}

export interface CreateProductInput {
  name: string;
  description?: string;
  category?: string;
  basePrice?: string;
}

export interface ProductMaterialRequirement {
  id: string;
  productId: string;
  materialId: string;
  quantityPerUnit: string;
  material: {
    id: string;
    name: string;
    sku: string | null;
    unit: { id: string; name: string; code: string };
  };
}

export interface ProductSize {
  id: string;
  businessId: string;
  productId: string;
  label: string;
  normalizedLabel: string;
  sortOrder: number;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  _count?: { orderItemSizes: number };
}

export interface ProductSizeTemplateEntry {
  id: string;
  templateId: string;
  label: string;
  normalizedLabel: string;
  sortOrder: number;
  createdAt: string;
  updatedAt: string;
}

export interface ProductSizeTemplate {
  id: string;
  code: string;
  name: string;
  sortOrder: number;
  entries: ProductSizeTemplateEntry[];
}

export interface ApplyProductSizeTemplateResult {
  created: ProductSize[];
  skipped: Array<{
    templateEntryId: string;
    label: string;
    existingSizeId: string;
    reason: "already_configured" | "inactive_size";
  }>;
}

export interface ProductSizeMaterialRequirement {
  id: string;
  businessId: string;
  productSizeId: string;
  materialId: string;
  quantityPerUnit: string;
  material: {
    id: string;
    name: string;
    sku: string | null;
    unit: { id: string; name: string; code: string };
  };
}
