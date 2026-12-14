import { useLanguage } from "../../../app/providers/LanguageProvider";
import { ApiError } from "../../../lib/api-client";
import type { EmployeeDashboard as EmployeeDashboardData } from "../types/analytics.types";
import "./analytics.css";

export function EmployeeDashboard({
  data,
  isLoading,
  error,
  onRetry,
}: {
  data: EmployeeDashboardData | undefined;
  isLoading: boolean;
  error: Error | null;
  onRetry: () => void;
}) {
  const { t } = useLanguage();

  return <main className="analytics-page employee-dashboard-page">
    <header className="analytics-heading">
      <div>
        <h1>{t("My work dashboard")}</h1>
        <p>{data?.employee ? t("Welcome back, {name}", { name: data.employee.fullName }) : t("Your assigned production work and progress")}</p>
      </div>
      {data?.employee?.jobTitle && <span className="employee-dashboard-role">{data.employee.jobTitle}</span>}
    </header>

    {isLoading ? <div className="analytics-state" role="status">{t("Loading your work dashboard…")}</div>
      : error ? <div className="analytics-error" role="alert">
        <span>{t(error instanceof ApiError ? error.message : "Unable to load your work dashboard.")}</span>
        <button className="analytics-retry" onClick={onRetry}>{t("Retry")}</button>
      </div>
      : data && !data.employee ? <section className="employee-dashboard-empty" role="status">
        <div className="employee-dashboard-empty-icon" aria-hidden="true">✓</div>
        <h2>{t("Employee profile not linked")}</h2>
        <p>{t("Your account is active, but it is not linked to an employee profile yet. Please contact your business owner or administrator.")}</p>
      </section>
      : data && data.assignedBatches.length === 0 ? <section className="employee-dashboard-empty" role="status">
        <div className="employee-dashboard-empty-icon" aria-hidden="true">✓</div>
        <h2>{t("No production work assigned")}</h2>
        <p>{t("There are no production batches assigned to you right now. Check again later or contact your production manager.")}</p>
      </section>
      : data && <>
        <div className="analytics-cards employee-dashboard-metrics">
          <article className="analytics-metric"><div className="analytics-metric-label"><span>{t("Assigned batches")}</span></div><strong>{data.summary.assignedBatchCount}</strong><small>{t("Non-cancelled batches assigned to you")}</small></article>
          <article className="analytics-metric"><div className="analytics-metric-label"><span>{t("Active batches")}</span></div><strong>{data.summary.activeBatchCount}</strong><small>{t("Planned or currently in progress")}</small></article>
          <article className="analytics-metric"><div className="analytics-metric-label"><span>{t("Planned garments")}</span></div><strong>{data.summary.plannedQuantity}</strong></article>
          <article className="analytics-metric"><div className="analytics-metric-label"><span>{t("Completed garments")}</span></div><strong>{data.summary.completedQuantity}</strong></article>
        </div>

        <section className="employee-dashboard-work">
          <div className="analytics-section-title"><h2>{t("Your production batches")}</h2><p>{t("Work assigned to your employee profile")}</p></div>
          <div className="employee-dashboard-batch-list">
            {data.assignedBatches.map((batch) => {
              const progress = batch.plannedQuantity > 0
                ? Math.min(100, Math.round((batch.completedQuantity / batch.plannedQuantity) * 100))
                : 0;
              return <article className="employee-dashboard-batch" key={batch.id}>
                <div className="employee-dashboard-batch-heading">
                  <div><h3>{batch.productName ?? t("Production batch")}</h3><span>{batch.batchNo}</span></div>
                  <span className={`employee-dashboard-status status-${batch.status.toLowerCase()}`}>{t(batch.status)}</span>
                </div>
                <div className="employee-dashboard-progress-label"><span>{t("Production progress")}</span><strong>{batch.completedQuantity} / {batch.plannedQuantity}</strong></div>
                <div className="employee-dashboard-progress" role="progressbar" aria-label={t("Production progress")} aria-valuemin={0} aria-valuemax={100} aria-valuenow={progress}>
                  <span style={{ width: `${progress}%` }} />
                </div>
                {batch.sizeAllocations.length > 0 && <div className="employee-dashboard-sizes">
                  <span>{t("Assigned sizes")}</span>
                  <ul>{batch.sizeAllocations.map((size) => <li key={`${batch.id}-${size.sizeLabelSnapshot}`}>{size.sizeLabelSnapshot}<strong>{size.quantity}</strong></li>)}</ul>
                </div>}
              </article>;
            })}
          </div>
        </section>
      </>}
  </main>;
}
