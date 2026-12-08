import { db } from './db.ts';

// Shared projection for the owner dashboard and the report-only integration.
// Legacy assessments stay visible in the dashboard. Lab receives only the three scheduled types.
export const reportFields = `id,kind,title,body,as_of AS "asOf",scheduled_for AS "scheduledFor",
  period_date::text AS "periodDate",sources,analysis_status AS "analysisStatus"`;
/** reportFields without the body, for lists. */
export const reportListFields = reportFields.replace('title,body,', 'title,');

export async function publishedLabReports() {
  const { rows } = await db.query(`SELECT ${reportFields} FROM reports
    WHERE kind IN ('market_brief','trade_review','portfolio_review')
    ORDER BY scheduled_for DESC,kind LIMIT 100`);
  return { reports: rows };
}
