import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { productsApi } from "../api/products.api";
import type { CreateProductInput } from "../types/product.types";
import { materialsApi } from "../../materials/api/materials.api";

export const productKeys = {
  all: ["products"] as const,
  requirements: (productId: string) => ["products", productId, "material-requirements"] as const,
  sizes: (productId: string) => ["products", productId, "sizes"] as const,
  sizeManagement: (productId: string) => ["products", productId, "sizes", "management"] as const,
  sizeTemplates: ["products", "size-templates"] as const,
  sizeRequirements: (productId: string, sizeId: string) => ["products", productId, "sizes", sizeId, "material-requirements"] as const,
};

export function productSizesQueryOptions(productId: string) {
  return {
    queryKey: productKeys.sizes(productId),
    queryFn: async () => (await productsApi.getSizes(productId)).filter((size) => size.isActive),
    enabled: Boolean(productId),
  } as const;
}

export function useProductSizes(productId: string | null) {
  return useQuery(productSizesQueryOptions(productId ?? ""));
}

export function useProductSizesForManagement(productId: string | null) {
  return useQuery({
    queryKey: productKeys.sizeManagement(productId ?? ""),
    queryFn: () => productsApi.getSizes(productId!),
    enabled: Boolean(productId),
  });
}

export function useProductSizeTemplates() {
  return useQuery({ queryKey: productKeys.sizeTemplates, queryFn: productsApi.getSizeTemplates });
}

export function useProductSizeRequirements(productId: string | null, sizeId: string | null) {
  return useQuery({
    queryKey: productKeys.sizeRequirements(productId ?? "", sizeId ?? ""),
    queryFn: () => productsApi.getSizeRequirements(productId!, sizeId!),
    enabled: Boolean(productId && sizeId),
  });
}

function useSizeMutation<TVariables, TResult>(mutationFn: (variables: TVariables) => Promise<TResult>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: async (_data, variables) => {
      const productId = (variables as { productId: string }).productId;
      // The base sizes key also covers the management query below it.
      await client.invalidateQueries({ queryKey: productKeys.sizes(productId) });
    },
  });
}

export function useCreateProductSize() {
  return useSizeMutation(({ productId, label, sortOrder }: { productId: string; label: string; sortOrder?: number }) =>
    productsApi.createSize(productId, { label, ...(sortOrder !== undefined ? { sortOrder } : {}) }));
}

export function useUpdateProductSize() {
  return useSizeMutation(({ productId, sizeId, changes }: { productId: string; sizeId: string; changes: { label?: string; sortOrder?: number; isActive?: boolean } }) =>
    productsApi.updateSize(productId, sizeId, changes));
}

export function useDeleteProductSize() {
  return useSizeMutation(({ productId, sizeId }: { productId: string; sizeId: string }) => productsApi.deleteSize(productId, sizeId));
}

export function useApplyProductSizeTemplate() {
  return useSizeMutation(({ productId, templateId, entryIds }: { productId: string; templateId: string; entryIds: string[] }) =>
    productsApi.applySizeTemplate(productId, templateId, entryIds));
}

function useSizeRequirementMutation<TVariables>(productIdOf: (variables: TVariables) => string, sizeIdOf: (variables: TVariables) => string, mutationFn: (variables: TVariables) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: async (_data, variables) => {
      await client.invalidateQueries({ queryKey: productKeys.sizeRequirements(productIdOf(variables), sizeIdOf(variables)) });
    },
  });
}

export function useAddProductSizeRequirement() {
  return useSizeRequirementMutation(
    (variables: { productId: string }) => variables.productId,
    (variables: { sizeId: string }) => variables.sizeId,
    ({ productId, sizeId, materialId, quantityPerUnit }: { productId: string; sizeId: string; materialId: string; quantityPerUnit: string }) => productsApi.addSizeRequirement(productId, sizeId, { materialId, quantityPerUnit }),
  );
}

export function useUpdateProductSizeRequirement() {
  return useSizeRequirementMutation(
    (variables: { productId: string }) => variables.productId,
    (variables: { sizeId: string }) => variables.sizeId,
    ({ productId, sizeId, requirementId, quantityPerUnit }: { productId: string; sizeId: string; requirementId: string; quantityPerUnit: string }) => productsApi.updateSizeRequirement(productId, sizeId, requirementId, quantityPerUnit),
  );
}

export function useRemoveProductSizeRequirement() {
  return useSizeRequirementMutation(
    (variables: { productId: string }) => variables.productId,
    (variables: { sizeId: string }) => variables.sizeId,
    ({ productId, sizeId, requirementId }: { productId: string; sizeId: string; requirementId: string }) => productsApi.removeSizeRequirement(productId, sizeId, requirementId),
  );
}

export function useProductMaterialRequirements(productId: string | null) {
  return useQuery({
    queryKey: productKeys.requirements(productId ?? ""),
    queryFn: () => productsApi.getRequirements(productId!),
    enabled: Boolean(productId),
  });
}

export function useBomMaterials() {
  return useQuery({ queryKey: ["materials", { includeArchived: false }], queryFn: () => materialsApi.getAll() });
}

function useRequirementMutation<TVariables>(mutationFn: (variables: TVariables) => Promise<unknown>) {
  const client = useQueryClient();
  return useMutation({
    mutationFn,
    onSuccess: async (_data, variables) => {
      const productId = (variables as { productId: string }).productId;
      await client.invalidateQueries({ queryKey: productKeys.requirements(productId) });
    },
  });
}

export function useAddMaterialRequirement() {
  return useRequirementMutation(({ productId, materialId, quantityPerUnit }: { productId: string; materialId: string; quantityPerUnit: string }) => productsApi.addRequirement(productId, { materialId, quantityPerUnit }));
}

export function useUpdateMaterialRequirement() {
  return useRequirementMutation(({ productId, requirementId, quantityPerUnit }: { productId: string; requirementId: string; quantityPerUnit: string }) => productsApi.updateRequirement(productId, requirementId, quantityPerUnit));
}

export function useRemoveMaterialRequirement() {
  return useRequirementMutation(({ productId, requirementId }: { productId: string; requirementId: string }) => productsApi.removeRequirement(productId, requirementId));
}

export function useProducts() {
  return useQuery({
    queryKey: productKeys.all,
    queryFn: productsApi.getAll,
  });
}

export function useCreateProduct() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (input: CreateProductInput) => productsApi.create(input),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: productKeys.all });
    },
  });
}
