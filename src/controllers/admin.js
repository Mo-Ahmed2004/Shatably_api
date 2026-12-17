import * as adminService from '../services/admins.js';
import * as statsService from '../services/stats.js';
import { REPORT_FORMATS } from '../utils/constants.js';
import { toCsv } from '../utils/csv.js';

// Response helpers
// payments-report-2026-11-01-2026-11-30.csv; a missing date is left out
const reportFileName = (type, { from, to }) => {
  const dates = [from, to].filter(Boolean).map((date) => date.toISOString().slice(0, 10));
  return `${[type, 'report', ...dates].join('-')}.csv`;
};

// Admin accounts
export const listAdmins = async (req, res) => {
  const data = await adminService.listAdmins();
  res.status(200).json({ status: 'success', data });
};

export const createAdmin = async (req, res) => {
  const admin = await adminService.createAdmin(req.user, req.body);
  res.status(201).json({ status: 'success', data: { admin } });
};

export const changeAdminRole = async (req, res) => {
  const admin = await adminService.changeAdminRole(req.user, req.params.adminId, req.body);
  res.status(200).json({ status: 'success', data: { admin } });
};

export const deleteAdmin = async (req, res) => {
  await adminService.deleteAdmin(req.user, req.params.adminId);
  res.status(204).send();
};

// Stats & reports
export const getStats = async (req, res) => {
  const data = await statsService.getStats(req.query);
  res.status(200).json({ status: 'success', data });
};

export const getReport = async (req, res) => {
  const { type } = req.params;
  const data = await statsService.getReport(req.user, type, req.query);

  if (req.query.format === REPORT_FORMATS.CSV) {
    // attachment() sets Content-Disposition, and text/csv from the file extension
    res.attachment(reportFileName(type, req.query)).send(toCsv(data.columns, data.rows));
    return;
  }
  res.status(200).json({ status: 'success', data });
};
