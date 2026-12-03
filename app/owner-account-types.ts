export type OwnerAccount = {
  id: string;
  name: string;
  activeFromMonth: string;
  revision: number;
  allocated: number;
  drawn: number;
  balance: number;
};

export type OwnerMonth = {
  month: string;
  closed: boolean;
  costKnown: boolean;
  profitBeforeDraws: number | null;
  drawn: number;
  availableProfit: number | null;
  shares: { ownerId: string; allocated: number; drawn: number }[];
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
