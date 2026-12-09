import { prisma } from "../../database/prisma.js";
import { nextBusinessCode } from "../business-codes/business-codes.service.js";

export interface CreateSupplierInput {
  businessId: string;
  name: string;
  contactName?: string;
  phone?: string;
  email?: string;
  address?: string;
  notes?: string;
}

export async function createSupplier(input: CreateSupplierInput) {
  return prisma.$transaction(async (tx) => {
    const business = await tx.business.findUnique({ where: { id: input.businessId }, select: { id: true } });
    if (!business) throw new Error("Business not found");
    const existing = await tx.supplier.findFirst({
      where: { businessId: input.businessId, name: { equals: input.name.trim(), mode: "insensitive" } },
      select: { id: true },
    });
    if (existing) throw new Error("A supplier with this name already exists for this business");
    const supplierCode = await nextBusinessCode(tx, input.businessId, "SUPPLIER", "SUP");
    return tx.supplier.create({
      data: {
        businessId: input.businessId,
        supplierCode,
        name: input.name.trim(),
        ...(input.contactName !== undefined ? { contactName: input.contactName } : {}),
        ...(input.phone !== undefined ? { phone: input.phone } : {}),
        ...(input.email !== undefined ? { email: input.email } : {}),
        ...(input.address !== undefined ? { address: input.address } : {}),
        ...(input.notes !== undefined ? { notes: input.notes } : {}),
      },
    });
  });
}

export async function getSuppliers(businessId: string) {
  return prisma.supplier.findMany({
    where: {
      businessId,
      isActive: true,
    },
    orderBy: {
      name: "asc",
    },
  });
}
