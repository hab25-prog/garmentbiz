import { apiClient } from "../../../lib/api-client";

export interface AcceptEmployeeInvitationResponse {
  success: true;
  message: string;
  data: { accepted: true };
}

export function acceptEmployeeInvitation(input: {
  token: string;
  password: string;
}): Promise<AcceptEmployeeInvitationResponse> {
  return apiClient.post<AcceptEmployeeInvitationResponse>(
    "/api/employees/invitations/accept",
    input,
    { authenticated: false, responseFormat: "envelope" },
  );
}

export type EmployeeInvitationRole =
  | "ADMIN"
  | "MANAGER"
  | "ACCOUNTANT"
  | "INVENTORY_MANAGER"
  | "PRODUCTION_MANAGER"
  | "EMPLOYEE";

export interface EmployeeInvitationDeliveryResponse {
  success: true;
  message: string;
  data: {
    invitation: { id: string; businessId: string; employeeId: string; email: string; role: EmployeeInvitationRole; status: string; expiresAt: string } | null;
    smtpAccepted: boolean;
    smtpAcceptedAtPersisted: boolean;
    deliveryStatus: "SMTP_NOT_ACCEPTED" | "SMTP_ACCEPTED_RECORDED" | "SMTP_ACCEPTED_UNRECORDED" | "NOT_SENT_CHANGED" | "NOT_SENT_CHECK_FAILED";
  };
}

export function createEmployeeInvitation(employeeId: string, role: EmployeeInvitationRole): Promise<EmployeeInvitationDeliveryResponse> {
  return apiClient.post<EmployeeInvitationDeliveryResponse>(
    `/api/employees/${encodeURIComponent(employeeId)}/invitations`,
    { role },
    { responseFormat: "envelope" },
  );
}
