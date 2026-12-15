import * as contractService from '../services/contracts.js';

// List & details
export const listContracts = async (req, res) => {
  const data = await contractService.listContracts(req.user, req.query);
  res.status(200).json({ status: 'success', data });
};

export const getContract = async (req, res) => {
  const data = await contractService.getContract(req.user, req.params.contractId);
  res.status(200).json({ status: 'success', data });
};

// Status transitions
export const changeContractStatus = async (req, res) => {
  const data = await contractService.changeContractStatus(req.user, req.params.contractId, req.body);
  res.status(200).json({ status: 'success', data });
};

export const changeMilestoneStatus = async (req, res) => {
  const data = await contractService.changeMilestoneStatus(
    req.user,
    req.params.contractId,
    req.params.milestoneId,
    req.body
  );
  res.status(200).json({ status: 'success', data });
};
