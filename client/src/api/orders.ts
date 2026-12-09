import { keepPreviousData, useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../lib/api';
import type { OrderStatus, PackagingStatus, QcStatus } from '../workflow/statuses';
import type { DocumentCategory } from '../workflow/documents';

import type { Department } from '../auth/roles';
import type { QcUpdate } from './qc';
import type { BillRelease, Container, PackagingUpdate } from './stages';

export type OrderListRow = {
  id: number;
  orderNo: string;
  piNumber: string;
  piDate: string;
  currency: string;
  totalValue?: string;
  status: OrderStatus;
  statusChangedAt: string;
  qcStatus: QcStatus | null;
  packagingStatus: PackagingStatus | null;
  expectedReadyDate: string | null;
  customerId: number;
  customerName: string;
  createdByName: string;
  createdAt: string;
  manufacturingUnit: string | null;
  /** 1 for the first (or only) shipment of an order; later part shipments count up. */
  shipmentNo: number;
  shipmentContainers: number | null;
  containersTotal: number | null;
};

export type OrderItem = {
  id?: number;
  productId?: number | null;
  productName: string;
  hsnCode: string | null;
  specification: string | null;
  quantity: string;
  unit: string;
  quantityMt: string | null;
  unitPrice?: string;
  lineTotal?: string;
};

/** A yes/no step on an order (lab reports, loading photos, courier, email, delivery …). */
export type OrderCheck = {
  key:
    | 'LAB_REPORTS'
    | 'LOADING_PHOTOS'
    | 'INVOICE_CHECKED'
    | 'INVOICE_CONFIRMED'
    | 'DOCS_COURIERED'
    | 'COURIER_CONFIRMED'
    | 'DOCS_EMAILED'
    | 'DOCS_RECEIVED'
    | 'DELIVERED';
  label: string;
  team: Department;
  /** When the step belongs in the flow. `release`: the invoice check before the BL is released. */
  stage: 'any' | 'production' | 'release' | 'delivery';
  /** One of the steps that must all be done before the order can be completed. */
  delivery: boolean;
  done: boolean;
  doneOn: string | null;
  note: string | null;
  updatedByName: string | null;
  updatedAt: string | null;
  dateLabel: string | null;
  dateRequired: boolean;
  noteLabel: string | null;
  hint: string | null;
  /** Another step that has to be done first. */
  waitingFor: string | null;
  canToggle: boolean;
};
export type ChecklistItem = { id: number; label: string; isDone: boolean; doneAt: string | null; doneByName: string | null };

export type OrderDocument = {
  id: number;
  category: DocumentCategory;
  title: string | null;
  referenceNo: string | null;
  originalName: string;
  mimeType: string;
  sizeBytes: number;
  paymentId: number | null;
  uploadedBy: number;
  uploadedByName: string;
  createdAt: string;
};

export type Payment = {
  id: number;
  paymentType: 'ADVANCE' | 'BALANCE';
  amount: string;
  currency: string;
  paymentDate: string | null;
  bankReference: string | null;
  payerBank: string | null;
  remarks: string | null;
  status: 'PENDING' | 'APPROVED' | 'REJECTED';
  recordedByName: string;
  recordedAt: string;
  decision: string | null;
  verificationRemarks: string | null;
  verifiedAt: string | null;
  verifiedByName: string | null;
  amountReceived: string | null;
  /** What the bank deducted from this payment, entered by Accounts. */
  bankCharges: string | null;
  bankCreditDate: string | null;
  bankCreditReference: string | null;
};

/** Refund on an order: Sales asks → Accounts approves → Accounts confirms it was paid → Sales closes it. */
export type Refund = {
  id: number;
  orderId: number;
  amount: string;
  currency: string;
  reason: string;
  status: 'REQUESTED' | 'APPROVED' | 'REJECTED' | 'REFUNDED' | 'CLOSED';
  requestedByName: string;
  requestedAt: string;
  decidedByName: string | null;
  decidedAt: string | null;
  decisionRemarks: string | null;
  refundedOn: string | null;
  refundReference: string | null;
  refundedByName: string | null;
  refundedAt: string | null;
  closedByName: string | null;
  closedAt: string | null;
};

/** One shipment lot of an order that goes in parts. Each lot is an order of its own with the full flow. */
export type ShipmentLot = { id: number; orderNo: string; shipmentNo: number; containers: number | null; booked: number; status: OrderStatus };

export type OrderDetail = {
  order: {
    id: number;
    orderNo: string;
    customerId: number;
    piNumber: string;
    piDate: string;
    currency: string;
    totalValue?: string;
    shippingCharge?: string;
    advancePercent?: string;
    advanceAmount?: string;
    balanceAmount?: string;
    creditAppliedAmount?: string;
    receivedAmount?: string;
    closedAt?: string | null;
    closureRemarks?: string | null;
    paymentTerms?: string | null;
    incoterm: string | null;
    /** Sea freight is included in this order's incoterm (saved with the order): the shipping charge is required. */
    freightIncluded: boolean;
    manufacturingUnit: string | null;
    destinationCountry: string | null;
    destinationPort: string | null;
    remarks: string | null;
    /** Instructions for production, shown to QC and Packaging. */
    preProductionRemarks: string | null;
    packagingTypes: string[];
    /** Containers of the whole order (every shipment). */
    containersTotal: number | null;
    /** Containers going in this shipment. */
    shipmentContainers: number | null;
    shipmentGroupId: number;
    shipmentNo: number;
    /** Freight forwarder's company name, entered by Documentation. */
    forwarderName: string | null;
    reviewRating: number | null;
    reviewText: string | null;
    reviewedAt: string | null;
    reviewedByName: string | null;
    status: OrderStatus;
    statusChangedAt: string;
    qcStatus: QcStatus | null;
    expectedReadyDate: string | null;
    packagingStatus: PackagingStatus | null;
    createdBy: number;
    createdByName: string;
    createdAt: string;
  };
  customer: {
    id: number;
    companyName: string;
    contactPerson: string | null;
    email: string | null;
    phone: string | null;
    city: string | null;
    state: string | null;
    country: string | null;
    manufacturingUnit: string | null;
  };
  items: OrderItem[];
  documents: OrderDocument[];
  payments: Payment[];
  history: {
    id: number;
    fromStatus: OrderStatus | null;
    toStatus: OrderStatus;
    remarks: string | null;
    changedAt: string;
    changedByName: string;
    /** Name of the person's role. */
    changedByRole: string;
  }[];
  qcUpdates: QcUpdate[];
  packagingUpdates: PackagingUpdate[];
  containers: Container[];
  billReleases: BillRelease[];
  /** Pre-shipment document checklist of this order. */
  documentChecklist: ChecklistItem[];
  checks: OrderCheck[];
  /** Files Sales still has to attach before Accounts can approve the advance (names). */
  missingAtAdvance: string[];
  /** An advance is payable and Sales has not recorded the payment yet, so Accounts has nothing to approve. */
  advanceWaitingForSales: boolean;
  /** The team that must act next when it is not the owner of the status (worked out by the server); null = the status owner. */
  nextTeam: Department | null;
  credits: { id: number; amount: string; currency: string; status: 'PENDING' | 'VERIFIED' | 'REJECTED'; remarks: string | null; createdAt: string }[];
  /** Refund requests, newest first. Empty for people who do not see prices. */
  refunds: Refund[];
  /** Every shipment of the order and how its containers are spread over them. */
  shipment: { list: ShipmentLot[]; containersTotal: number | null; containersPlanned: number; containersShipped: number; containersLeft: number };
  cancellation: { reason: string; statusBefore: OrderStatus; cancelledAt: string; cancelledByName: string } | null;
  closureChecklist: { key: string; label: string; ok: boolean }[] | null;
  permissions: {
    canEdit: boolean;
    canRecordAdvance: boolean;
    uploadCategories: DocumentCategory[];
    canViewPricing: boolean;
    /** Set for Accounts when a payment is waiting for their verification. */
    verifyPaymentId: number | null;
    canUpdateQc: boolean;
    /** Accounts: advance/balance is 0, confirm without a payment record. */
    confirmNoPaymentType: 'ADVANCE' | 'BALANCE' | null;
    canRecordBalance: boolean;
    /** The current stage waits on someone with this user's permissions. */
    yourTurn: boolean;
    balanceWaitingForGateIn: boolean;
    /** Advance / balance payable and shipping charge can be changed while the order is open. */
    canEditAmounts: boolean;
    canApplyCredit: boolean;
    canUpdatePackaging: boolean;
    canEditContainers: boolean;
    /** Add / remove containers: until the balance payment is recorded. */
    canAddContainers: boolean;
    canGateIn: boolean;
    canRelease: boolean;
    /** BL released and every container gated in: Documentation can move the order on. */
    canCompleteRelease: boolean;
    canEditChecklist: boolean;
    canReview: boolean;
    canClose: boolean;
    canCancel: boolean;
    canManageTracking: boolean;
    /** Documentation: freight forwarder and the number of containers in this shipment. */
    canEditBooking: boolean;
    /** Sales: containers of the order are not in any shipment yet. */
    canAddShipment: boolean;
    canRequestRefund: boolean;
    canDecideRefund: boolean;
    canConfirmRefund: boolean;
    canCloseRefund: boolean;
  };
};

export type OrderInput = {
  customerId: number;
  piNumber: string;
  piDate: string;
  currency: string;
  shippingCharge: number | null;
  /** Neither is required; they do not have to add up to the total. */
  advanceAmount: number | null;
  balanceAmount: number | null;
  paymentTerms: string | null;
  incoterm: string | null;
  manufacturingUnit: string | null;
  destinationCountry: string | null;
  destinationPort: string | null;
  remarks: string | null;
  preProductionRemarks: string | null;
  packagingTypes: string[];
  containersTotal: number | null;
  shipmentContainers: number | null;
  /** Registering the next shipment of this order (its id). */
  shipmentOf?: number | null;
  items: {
    productName: string;
    hsnCode: string | null;
    specification: string | null;
    quantity: number;
    unit: string;
    quantityMt: number | null;
    unitPrice: number;
  }[];
  advancePayment?: AdvancePaymentInput | null;
};

export type AdvancePaymentInput = {
  amount: number;
  paymentDate: string | null;
  bankReference: string | null;
  payerBank: string | null;
  remarks: string | null;
};

export type OrderListParams = {
  q?: string;
  status?: OrderStatus[];
  mine?: boolean;
  customerId?: number;
  /** Orders registered by this user (sales associate). */
  createdBy?: number;
  /** Orders of this manufacturing unit. */
  unit?: string;
  page?: number;
  pageSize?: number;
};

export function useOrders(params: OrderListParams, opts: { enabled?: boolean } = {}) {
  const search = new URLSearchParams();
  if (params.q) search.set('q', params.q);
  if (params.status?.length) search.set('status', params.status.join(','));
  if (params.mine) search.set('mine', '1');
  if (params.customerId) search.set('customerId', String(params.customerId));
  if (params.createdBy) search.set('createdBy', String(params.createdBy));
  if (params.unit) search.set('unit', params.unit);
  search.set('page', String(params.page ?? 1));
  search.set('pageSize', String(params.pageSize ?? 25));
  return useQuery({
    queryKey: ['orders', params],
    enabled: opts.enabled ?? true,
    queryFn: () => api<{ orders: OrderListRow[]; total: number }>(`/orders?${search}`),
    placeholderData: keepPreviousData,
  });
}

/** Choices for the All Orders filters: the people who register orders, and the manufacturing units. */
export function useOrderFilters() {
  return useQuery({
    queryKey: ['orders', 'filters'],
    queryFn: () => api<{ associates: { id: number; name: string }[]; units: string[] }>('/orders/filters'),
    staleTime: 60 * 1000,
  });
}

export function useOrderSummary(mine: boolean) {
  return useQuery({
    queryKey: ['orders', 'summary', mine],
    queryFn: () => api<{ counts: Partial<Record<OrderStatus, number>> }>(`/orders/summary${mine ? '?mine=1' : ''}`),
  });
}

export function useOrder(id: number) {
  // Refetch when the tab gets focus again so nobody acts on an order another department already moved.
  return useQuery({ queryKey: ['order', id], enabled: id > 0, refetchOnWindowFocus: true, queryFn: () => api<OrderDetail>(`/orders/${id}`) });
}

function useInvalidateOrders() {
  const qc = useQueryClient();
  return (id?: number) => {
    qc.invalidateQueries({ queryKey: ['orders'] });
    qc.invalidateQueries({ queryKey: ['customer'] });
    if (id) qc.invalidateQueries({ queryKey: ['order', id] });
  };
}

export function useSaveOrder() {
  const invalidate = useInvalidateOrders();
  return useMutation({
    mutationFn: ({ id, ...body }: OrderInput & { id?: number }) =>
      api<{ id?: number; advancePaymentId?: number | null }>(id ? `/orders/${id}` : '/orders', {
        method: id ? 'PATCH' : 'POST',
        body: JSON.stringify(body),
      }),
    onSuccess: (_d, vars) => invalidate(vars.id),
  });
}

export function useRecordAdvance(orderId: number) {
  const invalidate = useInvalidateOrders();
  return useMutation({
    mutationFn: (body: AdvancePaymentInput) =>
      api<{ paymentId: number }>(`/orders/${orderId}/payments`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => invalidate(orderId),
  });
}

export function uploadDocuments(
  orderId: number,
  files: File[],
  fields: { category: DocumentCategory; referenceNo?: string; title?: string; paymentId?: number | null },
) {
  const form = new FormData();
  form.set('category', fields.category);
  if (fields.referenceNo) form.set('referenceNo', fields.referenceNo);
  if (fields.title) form.set('title', fields.title);
  if (fields.paymentId) form.set('paymentId', String(fields.paymentId));
  for (const f of files) form.append('files', f);
  return api<{ documentIds: number[] }>(`/orders/${orderId}/documents`, { method: 'POST', body: form });
}

export function useUploadDocuments(orderId: number) {
  const invalidate = useInvalidateOrders();
  return useMutation({
    mutationFn: (args: { files: File[]; category: DocumentCategory; referenceNo?: string; paymentId?: number | null }) =>
      uploadDocuments(orderId, args.files, args),
    onSuccess: () => invalidate(orderId),
  });
}

export function useRemoveDocument(orderId: number) {
  const invalidate = useInvalidateOrders();
  return useMutation({
    mutationFn: (docId: number) => api(`/documents/${docId}`, { method: 'DELETE' }),
    onSuccess: () => invalidate(orderId),
  });
}

export function useProductSuggestions() {
  return useQuery({
    queryKey: ['products', 'suggestions'],
    queryFn: async () => (await api<{ products: { id: number; name: string; unit: string; hsCode: string | null }[] }>('/products/suggestions')).products,
    staleTime: 30 * 1000,
  });
}

/** Dropdown lists MD/Admin manages (Administration → Dropdown lists). Active options only. */
export type OptionListKey = 'INCOTERM' | 'MANUFACTURING_UNIT' | 'PACKAGING_TYPE' | 'BL_TYPE' | 'SHIPMENT_DOCUMENT' | 'QUANTITY_UNIT';
const NO_OPTIONS: Record<OptionListKey, string[]> = { INCOTERM: [], MANUFACTURING_UNIT: [], PACKAGING_TYPE: [], BL_TYPE: [], SHIPMENT_DOCUMENT: [], QUANTITY_UNIT: [] };
const useOptionsQuery = () =>
  useQuery({
    queryKey: ['options'],
    queryFn: () => api<{ lists: Record<OptionListKey, string[]>; shippingIncoterms: string[] }>('/options'),
    staleTime: 60 * 1000,
  });
export function useOptions() {
  return useOptionsQuery().data?.lists ?? NO_OPTIONS;
}
/**
 * Incoterms that include sea freight (CIF, DAP, DDP): the order form offers a shipping charge, which is optional.
 * FOB does not include it, so there is no shipping charge field. MD/Admin sets this per incoterm.
 */
export function useShippingIncoterms(): string[] {
  return useOptionsQuery().data?.shippingIncoterms ?? [];
}
/** The list's options plus the value already saved (an option hidden later still shows on the record that uses it). */
export const withSaved = (options: string[], ...saved: (string | null | undefined)[]) => [
  ...options,
  ...saved.filter((v): v is string => !!v && !options.includes(v)),
];

/** Tick or un-tick one step of an order. */
export function useSetCheck(orderId: number) {
  const invalidate = useInvalidateOrders();
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ key, ...body }: { key: OrderCheck['key']; done: boolean; doneOn?: string | null; note?: string | null }) =>
      api<OrderDetail>(`/orders/${orderId}/checks/${key}`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => {
      invalidate(orderId);
      // A step can move the order to another team's list.
      for (const key of ['documentation', 'accounts', 'admin', 'reports']) qc.invalidateQueries({ queryKey: [key] });
    },
  });
}

export function useSaveAmounts(orderId: number) {
  const invalidate = useInvalidateOrders();
  return useMutation({
    mutationFn: (body: { advanceAmount: number; balanceAmount: number; shippingCharge: number; remarks: string | null }) =>
      api<OrderDetail>(`/orders/${orderId}/amounts`, { method: 'PATCH', body: JSON.stringify(body) }),
    onSuccess: () => invalidate(orderId),
  });
}

/** Refund steps. Each returns the fresh order. */
export function useRefundAction(orderId: number) {
  const invalidate = useInvalidateOrders();
  const qc = useQueryClient();
  type Action =
    | { action: 'request'; amount: number; reason: string }
    | { action: 'decide'; id: number; decision: 'APPROVED' | 'REJECTED'; remarks: string | null }
    | { action: 'refunded'; id: number; refundedOn: string | null; reference: string | null }
    | { action: 'close'; id: number };
  return useMutation({
    mutationFn: (a: Action) => {
      const { action, ...body } = a;
      const path = a.action === 'request' ? `/orders/${orderId}/refunds` : `/refunds/${a.id}/${a.action}`;
      return api<OrderDetail>(path, { method: 'POST', body: JSON.stringify(body) });
    },
    onSuccess: () => {
      invalidate(orderId);
      for (const key of ['refunds', 'accounts', 'admin', 'reports']) qc.invalidateQueries({ queryKey: [key] });
    },
  });
}

export type RefundRow = Refund & { orderNo: string; customerName: string };
/** Refunds of the orders this user may see; the ones that need someone come first. */
export function useRefunds(enabled = true) {
  return useQuery({
    queryKey: ['refunds'],
    enabled,
    queryFn: async () => (await api<{ refunds: RefundRow[] }>('/refunds')).refunds,
    refetchInterval: 60_000,
  });
}

export function useSaveReview(orderId: number) {
  const invalidate = useInvalidateOrders();
  return useMutation({
    mutationFn: (body: { rating: number | null; text: string }) =>
      api<OrderDetail>(`/orders/${orderId}/review`, { method: 'POST', body: JSON.stringify(body) }),
    onSuccess: () => invalidate(orderId),
  });
}
