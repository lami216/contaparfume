export type OwnerAccount = {
  id: string;
  name: string;
  activeFromMonth: string;
  revision: number;
  allocated: number;
  drawn: number;
  balance: number;
};

export type OwnerAccountSource = { ownerId: string; month: string };

export type OwnerMonth = {
  month: string;
  revision: number;
  closed: boolean;
  canClose: boolean;
  closedAt?: string;
  costKnown: boolean;
  profitBeforeDraws: number | null;
  drawn: number;
  availableProfit: number | null;
  shares: OwnerMonthShare[];
};

export type OwnerMonthShare = {
  ownerId: string;
  percent: number;
  allocated: number | null;
  drawn: number;
  openingBalance: number;
  balance: number | null;
  carryForward?: boolean;
  carryAmount?: number;
};

export type OwnerWithdrawal = {
  id: string;
  number: string;
  sequence?: number;
  ownerId: string;
  ownerName: string;
  note?: string | null;
  total: number;
  occurredAt: string;
  businessDate: string;
  recordedAt?: string;
  paymentMethod: string;
  status: "posted" | "voided";
  revision: number;
};

export type OwnerAccountsResponse = {
  today: string;
  currentMonth: string;
  owners: OwnerAccount[];
  months: OwnerMonth[];
  withdrawals: OwnerWithdrawal[];
};
