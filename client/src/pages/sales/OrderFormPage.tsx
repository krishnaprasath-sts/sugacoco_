import { useEffect, useMemo, useRef, useState, type FormEvent } from 'react';
import { useNavigate, useParams, useSearchParams } from 'react-router';
import {
  Alert,
  Autocomplete,
  Box,
  Button,
  Card,
  CardContent,
  Checkbox,
  Collapse,
  Divider,
  FormControlLabel,
  Grid,
  IconButton,
  InputAdornment,
  Link,
  MenuItem,
  Skeleton,
  Stack,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import AddOutlined from '@mui/icons-material/AddOutlined';
import DeleteOutline from '@mui/icons-material/DeleteOutlined';
import { useCustomer, type Customer } from '../../api/customers';
import { uploadDocuments, useOptions, useOrder, useProductSuggestions, useSaveOrder, useShippingIncoterms, withSaved, type OrderInput } from '../../api/orders';
import { CURRENCIES, currencyLabel, currencySymbol, lineTotal, parseNum, round2, sum } from '../../lib/money';
import { formatMoney } from '../../lib/format';
import { fieldErrors, formError } from '../../lib/formErrors';
import PageHeader from '../../components/PageHeader';
import FilePicker from '../../components/FilePicker';
import { useToast } from '../../components/useToast';
import CustomerPicker from './CustomerPicker';
import type { DocumentCategory } from '../../workflow/documents';

/** Shipping and production section: every field is required (client change S6). */
const SECTION_FIELDS = ['incoterm', 'manufacturingUnit', 'destinationCountry', 'destinationPort', 'packagingTypes', 'preProductionRemarks', 'containersTotal', 'shipmentContainers'];
const whole = (v: string) => (/^\d+$/.test(v.trim()) ? Number(v.trim()) : NaN);

type ItemRow = {
  key: number;
  productName: string;
  hsnCode: string;
  specification: string;
  quantity: string;
  unit: string;
  quantityMt: string;
  unitPrice: string;
};

let nextKey = 1;
const emptyItem = (): ItemRow => ({ key: nextKey++, productName: '', hsnCode: '', specification: '', quantity: '', unit: 'MT', quantityMt: '', unitPrice: '' });
const today = () => new Date().toLocaleDateString('en-CA'); // YYYY-MM-DD in local time
const numOrUndef = (v: string) => (Number.isNaN(parseNum(v)) ? undefined : parseNum(v));
const textOrNull = (v: string) => (v.trim() ? v.trim() : null);

/** Number input that accepts "1,250.50" and shows a numeric keypad on phones. */
function NumberField(props: React.ComponentProps<typeof TextField>) {
  return <TextField {...props} slotProps={{ ...props.slotProps, htmlInput: { inputMode: 'decimal', ...((props.slotProps?.htmlInput as object) ?? {}) } }} />;
}

export default function OrderFormPage() {
  const params = useParams();
  const editId = params.id ? Number(params.id) : null;
  const badId = params.id !== undefined && !(Number(params.id) > 0);
  const [search] = useSearchParams();
  const navigate = useNavigate();
  const toast = useToast();
  const save = useSaveOrder();
  const { data: suggestions = [] } = useProductSuggestions();

  const existing = useOrder(editId && editId > 0 ? editId : 0);
  // The next shipment of an order that goes in parts (?shipmentOf=<order id>): same customer and PI, its own flow.
  const shipmentOfId = editId ? null : Number(search.get('shipmentOf')) || null;
  const parent = useOrder(shipmentOfId ?? 0);
  // Active products, plus any older product already saved on the order being edited.
  const productOptions = useMemo(() => {
    const names = suggestions.map((s) => s.name);
    for (const i of (existing.data ?? parent.data)?.items ?? []) if (!names.includes(i.productName)) names.push(i.productName);
    return names;
  }, [suggestions, existing.data, parent.data]);
  const preselectId = editId || shipmentOfId ? null : Number(search.get('customerId')) || null;
  const preselect = useCustomer(preselectId);

  const [customer, setCustomer] = useState<Customer | null>(null);
  const [piNumber, setPiNumber] = useState('');
  const [piDate, setPiDate] = useState(today());
  const [currency, setCurrency] = useState<string>(CURRENCIES[0]);
  const [items, setItems] = useState<ItemRow[]>(() => [emptyItem()]);
  // Amounts payable. Neither is required and they do not have to add up to the order total.
  const [shippingCharge, setShippingCharge] = useState('');
  const [advanceAmount, setAdvanceAmount] = useState('');
  /** null = follow "total − advance"; a string = typed by the user. */
  const [balanceOverride, setBalanceOverride] = useState<string | null>(null);
  const [paymentTerms, setPaymentTerms] = useState('');
  const [remarks, setRemarks] = useState('');
  // Shipment and production
  const [incoterm, setIncoterm] = useState('');
  const [manufacturingUnit, setManufacturingUnit] = useState('');
  const [destinationCountry, setDestinationCountry] = useState('');
  const [destinationPort, setDestinationPort] = useState('');
  const [preProductionRemarks, setPreProductionRemarks] = useState('');
  const [packagingTypes, setPackagingTypes] = useState<string[]>([]);
  // Containers of the whole order, and how many of them go in this shipment (empty = all of them).
  const [containersTotal, setContainersTotal] = useState('');
  const [shipmentContainers, setShipmentContainers] = useState('');
  const options = useOptions();
  // CIF, DAP, DDP: sea freight is included, so a shipping charge can be entered (optional). FOB has none.
  const savedOrder = existing.data?.order;
  const freightIncluded = useShippingIncoterms().includes(incoterm) || (!!savedOrder?.freightIncluded && savedOrder.incoterm === incoterm);
  const shippingOn = freightIncluded;
  // A later shipment, or an order that already has several: customer, PI and currency are the same on all of them.
  const laterShipment = !!shipmentOfId || (savedOrder?.shipmentNo ?? 1) > 1;
  const groupLocked = laterShipment || (existing.data?.shipment.list.length ?? 1) > 1;
  const units = withSaved(options.QUANTITY_UNIT, ...items.map((i) => i.unit));
  /** Files that must be chosen before a new order can be submitted. */
  const [missingFiles, setMissingFiles] = useState<string[]>([]);

  // Create only: advance payment already reported + files
  const [recordAdvance, setRecordAdvance] = useState(false);
  const [adv, setAdv] = useState({ amount: '', paymentDate: today(), bankReference: '', payerBank: '', remarks: '' });
  const [files, setFiles] = useState<Record<'QUOTATION' | 'PI' | 'ADVANCE_VOUCHER', File[]>>({ QUOTATION: [], PI: [], ADVANCE_VOUCHER: [] });
  const [initialized, setInitialized] = useState(!editId && !shipmentOfId);

  // Pre-fill customer from ?customerId= once. After that the user may clear or change it freely.
  const preselectApplied = useRef(false);
  useEffect(() => {
    if (preselectApplied.current || !preselect.data) return;
    preselectApplied.current = true;
    chooseCustomer(preselect.data.customer);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [preselect.data]);

  /** Choosing a customer fills their manufacturing unit and country, unless something is already typed. */
  function chooseCustomer(c: Customer | null) {
    setCustomer(c);
    if (!c) return;
    // Only a unit that can still be chosen (a hidden one would be refused when saving).
    if (c.manufacturingUnit && options.MANUFACTURING_UNIT.includes(c.manufacturingUnit)) setManufacturingUnit((v) => v || c.manufacturingUnit || '');
    if (c.country) setDestinationCountry((v) => v || c.country || '');
  }
  // Credit info for whichever customer is selected now.
  const selectedCustomer = useCustomer(customer?.id ?? null);

  // Edit: copy the saved order into the form once. Next shipment: start from the first shipment's details.
  useEffect(() => {
    const src = editId ? existing : shipmentOfId ? parent : null;
    if (!src || initialized || !src.data || !src.isFetchedAfterMount) return;
    const { order, items: saved, customer: savedCustomer } = src.data;
    setCustomer(savedCustomer as unknown as Customer);
    setPiNumber(order.piNumber);
    setPiDate(order.piDate);
    setCurrency(order.currency);
    setItems(
      saved.map((i) => ({
        key: nextKey++,
        productName: i.productName,
        hsnCode: i.hsnCode ?? '',
        specification: i.specification ?? '',
        quantity: String(Number(i.quantity)),
        unit: i.unit,
        quantityMt: i.quantityMt ? String(Number(i.quantityMt)) : '',
        unitPrice: String(Number(i.unitPrice)),
      })),
    );
    const num = (v?: string | null) => (Number(v ?? 0) ? String(Number(v)) : '');
    if (editId) {
      // The amounts of a new shipment are its own: they are not copied from the first one.
      setShippingCharge(num(order.shippingCharge));
      setAdvanceAmount(num(order.advanceAmount));
      const auto = Math.max(0, round2(Number(order.totalValue ?? 0) - Number(order.advanceAmount ?? 0) - Number(order.creditAppliedAmount ?? 0)));
      if (Math.abs(auto - Number(order.balanceAmount ?? 0)) >= 0.005) setBalanceOverride(String(Number(order.balanceAmount)));
    }
    setContainersTotal(String(src.data.shipment.containersTotal ?? order.containersTotal ?? ''));
    setShipmentContainers(editId ? String(order.shipmentContainers ?? '') : String(src.data.shipment.containersLeft || ''));
    setPaymentTerms(order.paymentTerms ?? '');
    setRemarks(order.remarks ?? '');
    setIncoterm(order.incoterm ?? '');
    setManufacturingUnit(order.manufacturingUnit ?? '');
    setDestinationCountry(order.destinationCountry ?? '');
    setDestinationPort(order.destinationPort ?? '');
    setPreProductionRemarks(order.preProductionRemarks ?? '');
    setPackagingTypes(order.packagingTypes ?? []);
    setInitialized(true);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [editId, shipmentOfId, initialized, existing.data, existing.isFetchedAfterMount, parent.data, parent.isFetchedAfterMount]);

  // Live totals (same rounding as the server)
  const totals = useMemo(() => {
    const lines = items.map((i) => {
      const q = parseNum(i.quantity);
      const p = parseNum(i.unitPrice);
      return Number.isNaN(q) || Number.isNaN(p) ? 0 : lineTotal(q, p);
    });
    const products = sum(lines);
    const ship = parseNum(shippingCharge);
    const shipping = !shippingOn || Number.isNaN(ship) ? 0 : round2(ship);
    const total = round2(products + shipping);
    const adv = parseNum(advanceAmount);
    const advance = Number.isNaN(adv) ? 0 : round2(adv);
    // Customer credit already used on this order (edit only) comes off the balance too.
    const credit = Number(existing.data?.order.creditAppliedAmount ?? 0);
    const auto = Math.max(0, round2(total - advance - credit));
    const typed = balanceOverride !== null ? parseNum(balanceOverride) : NaN;
    const balance = Number.isNaN(typed) ? auto : round2(typed);
    const percent = total > 0 && advance > 0 ? Math.round((advance / total) * 1000) / 10 : 0;
    return { lines, products, shipping, total, advance, auto, balance, percent };
  }, [items, shippingCharge, shippingOn, advanceAmount, balanceOverride, existing.data]);

  /** Amounts typed in a way that is not a number ("5000 USD"): caught here, never silently saved as empty. */
  const [typos, setTypos] = useState<Record<string, string>>({});
  const errors: Record<string, string> = { ...fieldErrors(save.error), ...typos };
  const general = formError(save.error);
  const [uploading, setUploading] = useState(false);
  // The SWIFT copy is mandatory at order creation: when an advance amount is entered, the payment is
  // recorded with the order, so Accounts always has something to approve.
  const advanceRequired = !editId && totals.advance > 0;
  const advanceOn = !editId && (recordAdvance || advanceRequired);
  const advanceReceived = numOrUndef(adv.amount) ?? (advanceRequired ? totals.advance : undefined);

  const updateItem = (key: number, patch: Partial<ItemRow>) =>
    setItems((list) => list.map((i) => (i.key === key ? { ...i, ...patch } : i)));

  async function onSubmit(e: FormEvent) {
    e.preventDefault();
    save.reset();
    const notNumber = (v: string | null) => !!v && v.trim() !== '' && Number.isNaN(parseNum(v));
    const bad: Record<string, string> = {};
    if (shippingOn && notNumber(shippingCharge)) bad.shippingCharge = 'Enter a number only, e.g. 1250.50';
    if (notNumber(advanceAmount)) bad.advanceAmount = 'Enter a number only, e.g. 1250.50';
    if (notNumber(balanceOverride)) bad.balanceAmount = 'Enter a number only, e.g. 1250.50';
    if (advanceOn && notNumber(adv.amount)) bad.amount = 'Enter a number only, e.g. 1250.50';
    // Shipping and production: every field is required.
    const need: Record<string, string> = {};
    if (!incoterm) need.incoterm = 'Choose the incoterm';
    if (!manufacturingUnit) need.manufacturingUnit = 'Choose the manufacturing unit';
    if (!destinationCountry.trim()) need.destinationCountry = 'Enter the country of destination';
    if (!destinationPort.trim()) need.destinationPort = 'Enter the port of destination';
    if (!packagingTypes.length) need.packagingTypes = 'Choose at least one packaging method';
    if (!preProductionRemarks.trim()) need.preProductionRemarks = 'Enter the pre-production remarks / instructions';
    const totalContainers = whole(containersTotal);
    if (!(totalContainers >= 1)) need.containersTotal = 'Enter the number of containers (whole number)';
    const lotContainers = shipmentContainers.trim() ? whole(shipmentContainers) : null;
    if (lotContainers !== null && !(lotContainers >= 1)) need.shipmentContainers = 'Enter a whole number, at least 1';
    else if (lotContainers !== null && totalContainers >= 1 && lotContainers > totalContainers) need.shipmentContainers = 'Cannot be more than the containers of the whole order';
    setTypos({ ...bad, ...need });
    if (Object.keys(bad).length) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    if (Object.keys(need).length) {
      document.getElementById('shipping-production')?.scrollIntoView({ behavior: 'smooth' });
      return;
    }
    // PI and Quotation must be attached before an order can be submitted; so must the SWIFT copy of a reported advance.
    if (!editId) {
      const missing = [
        !files.PI.length && 'PI',
        !files.QUOTATION.length && 'Quotation',
        advanceOn && !files.ADVANCE_VOUCHER.length && 'SWIFT copy of the advance payment',
      ].filter((v): v is string => !!v);
      setMissingFiles(missing);
      if (missing.length) {
        document.getElementById('order-documents')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
        return;
      }
    }
    const body: OrderInput & { id?: number } = {
      id: editId ?? undefined,
      customerId: customer?.id ?? 0,
      piNumber: piNumber.trim(),
      piDate,
      currency,
      shippingCharge: shippingOn ? (numOrUndef(shippingCharge) ?? null) : null,
      advanceAmount: numOrUndef(advanceAmount) ?? null,
      balanceAmount: balanceOverride !== null ? (numOrUndef(balanceOverride) ?? null) : null,
      paymentTerms: textOrNull(paymentTerms),
      incoterm: textOrNull(incoterm),
      manufacturingUnit: textOrNull(manufacturingUnit),
      destinationCountry: textOrNull(destinationCountry),
      destinationPort: textOrNull(destinationPort),
      remarks: textOrNull(remarks),
      preProductionRemarks: textOrNull(preProductionRemarks),
      packagingTypes,
      containersTotal: totalContainers,
      shipmentContainers: lotContainers,
      ...(shipmentOfId ? { shipmentOf: shipmentOfId } : {}),
      items: items.map((i) => ({
        productName: i.productName.trim(),
        hsnCode: textOrNull(i.hsnCode),
        specification: textOrNull(i.specification),
        quantity: numOrUndef(i.quantity) as number,
        unit: i.unit,
        quantityMt: i.unit === 'MT' ? null : (numOrUndef(i.quantityMt) ?? null),
        unitPrice: numOrUndef(i.unitPrice) as number,
      })),
      advancePayment:
        advanceOn
          ? {
              amount: advanceReceived as number,
              paymentDate: adv.paymentDate || null,
              bankReference: textOrNull(adv.bankReference),
              payerBank: textOrNull(adv.payerBank),
              remarks: textOrNull(adv.remarks),
            }
          : null,
    };

    let result: Awaited<ReturnType<typeof save.mutateAsync>>;
    try {
      result = await save.mutateAsync(body);
    } catch (err) {
      // Take the user to the section the server complained about.
      const failed = fieldErrors(err);
      const onlySection = Object.keys(failed).length > 0 && Object.keys(failed).every((k) => SECTION_FIELDS.includes(k));
      if (onlySection) document.getElementById('shipping-production')?.scrollIntoView({ behavior: 'smooth' });
      else window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }

    if (editId) {
      toast('Order updated');
      navigate(`/orders/${editId}`);
      return;
    }

    // Upload chosen files now that the order exists.
    const orderId = result.id!;
    const failed: string[] = [];
    setUploading(true);
    for (const category of Object.keys(files) as (keyof typeof files)[]) {
      if (!files[category].length) continue;
      // A SWIFT copy chosen and then left behind (the advance was cleared) is not sent: it has no payment.
      if (category === 'ADVANCE_VOUCHER' && !result.advancePaymentId) continue;
      try {
        await uploadDocuments(orderId, files[category], {
          category: category as DocumentCategory,
          paymentId: category === 'ADVANCE_VOUCHER' ? result.advancePaymentId : null,
        });
      } catch (err) {
        failed.push(`${category === 'PI' ? 'PI' : category.toLowerCase().replace('_', ' ')}: ${(err as Error).message}`);
      }
    }
    setUploading(false);
    if (failed.length) toast(`Order created, but some files did not upload. ${failed.join('; ')}`, 'warning');
    else toast(shipmentOfId ? 'Shipment registered and sent to Accounts for advance verification' : 'Order created and sent to Accounts for advance verification');
    navigate(`/orders/${orderId}`);
  }

  if (badId) return <NotFoundAlert />;
  if (shipmentOfId && parent.isError) {
    return (
      <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => navigate('/sales/orders')}>My orders</Button>}>
        {formError(parent.error) ?? 'Could not load the order this shipment belongs to.'}
      </Alert>
    );
  }
  if (shipmentOfId && (parent.isPending || !initialized)) return <Skeleton variant="rounded" height={420} />;
  if (shipmentOfId && parent.data && !parent.data.permissions.canAddShipment) {
    return (
      <Alert severity="info" action={<Button color="inherit" size="small" onClick={() => navigate(`/orders/${shipmentOfId}`)}>Open order</Button>}>
        Every container of {parent.data.order.orderNo} is already in a shipment, so there is no further shipment to register.
      </Alert>
    );
  }
  if (editId && existing.isError) {
    return (
      <Alert severity="error" action={<Button color="inherit" size="small" onClick={() => navigate('/sales/orders')}>My orders</Button>}>
        {formError(existing.error) ?? 'Could not load this order.'}
      </Alert>
    );
  }
  if (editId && (existing.isPending || !initialized)) return <Skeleton variant="rounded" height={420} />;
  if (editId && existing.data && !existing.data.permissions.canEdit) {
    return (
      <Alert severity="info" action={<Button color="inherit" size="small" onClick={() => navigate(`/orders/${editId}`)}>Open order</Button>}>
        This order can no longer be edited. Accounts has approved the advance payment or the order has moved on.
      </Alert>
    );
  }

  const money = (v: number) => formatMoney(v, currency);
  const symbol = currencySymbol(currency);
  const submitting = save.isPending || uploading;

  return (
    <Box component="form" onSubmit={onSubmit} noValidate>
      <PageHeader
        back={editId ? { to: `/orders/${editId}`, label: 'Back to order' } : shipmentOfId ? { to: `/orders/${shipmentOfId}`, label: 'Back to order' } : undefined}
        overline="Orders"
        title={editId ? `Edit ${existing.data?.order.orderNo}` : shipmentOfId ? `Next shipment of ${parent.data?.order.orderNo.replace(/-S\d+$/, '')}` : 'Create Order / PI'}
        subtitle={
          editId
            ? 'Changes are recorded in the order history.'
            : shipmentOfId
              ? 'Same customer and PI. This shipment goes through the full process on its own: Accounts, QC, Packaging, Documentation and BL.'
              : 'Register the PI approved by the customer. It goes to Accounts for advance verification.'
        }
      />
      {shipmentOfId && (
        <Alert severity="info" sx={{ mb: 2 }}>
          Enter the products, quantities and amounts of <strong>this shipment only</strong>. The details below are copied from the first shipment: correct what is different.
        </Alert>
      )}

      {general && (
        <Alert severity="error" sx={{ mb: 2 }}>
          {general}
        </Alert>
      )}
      {Object.keys(errors).length > 0 && (
        <Alert severity="error" sx={{ mb: 2 }}>
          Please check the highlighted fields.
        </Alert>
      )}

      <Grid container spacing={2} sx={{ alignItems: 'flex-start' }}>
        <Grid size={{ xs: 12, md: 8 }}>
          <Stack spacing={2}>
            {/* Customer & PI */}
            <Card>
              <CardContent>
                <Typography variant="subtitle1" sx={{ mb: 2 }}>
                  Customer & PI
                </Typography>
                <Stack spacing={2}>
                  <CustomerPicker value={customer} onChange={chooseCustomer} error={errors.customerId} disabled={groupLocked} />
                  {customer && selectedCustomer.data?.customer.id === customer.id && selectedCustomer.data.credit.some((c) => Number(c.available) > 0) && (
                    <Alert severity="info">
                      This customer has available credit:{' '}
                      {selectedCustomer.data.credit.map((c) => formatMoney(c.available, c.currency)).join(', ')}. After you create the order, use
                      “Use customer credit” in its Payment card. Accounts verifies it.
                    </Alert>
                  )}
                  <Grid container spacing={2}>
                    <Grid size={{ xs: 12, sm: CURRENCIES.length > 1 ? 5 : 6 }}>
                      <TextField
                        label="PI number"
                        required
                        disabled={groupLocked}
                        value={piNumber}
                        onChange={(e) => setPiNumber(e.target.value)}
                        error={!!errors.piNumber}
                        helperText={errors.piNumber ?? (groupLocked ? 'Same for every shipment of the order' : undefined)}
                      />
                    </Grid>
                    <Grid size={{ xs: 12, sm: CURRENCIES.length > 1 ? 4 : 6 }}>
                      <TextField
                        label="PI date"
                        type="date"
                        required
                        value={piDate}
                        onChange={(e) => setPiDate(e.target.value)}
                        error={!!errors.piDate}
                        helperText={errors.piDate}
                        slotProps={{ inputLabel: { shrink: true } }}
                      />
                    </Grid>
                    {CURRENCIES.length > 1 && <Grid size={{ xs: 12, sm: 3 }}>
                      <TextField
                        select
                        label="Currency"
                        required
                        disabled={groupLocked}
                        value={currency}
                        onChange={(e) => setCurrency(e.target.value)}
                        error={!!errors.currency}
                        helperText={errors.currency ?? 'All amounts on this order'}
                      >
                        {/* An order saved in a currency that is no longer offered still shows it. */}
                        {[...CURRENCIES, ...((CURRENCIES as readonly string[]).includes(currency) ? [] : [currency])].map((c) => (
                          <MenuItem key={c} value={c}>
                            {currencyLabel(c)}
                          </MenuItem>
                        ))}
                      </TextField>
                    </Grid>}
                  </Grid>
                </Stack>
              </CardContent>
            </Card>

            {/* Products */}
            <Card>
              <CardContent>
                <Typography variant="subtitle1" sx={{ mb: 2 }}>
                  Products
                </Typography>
                {errors.items && (
                  <Alert severity="error" sx={{ mb: 2 }}>
                    {errors.items}
                  </Alert>
                )}
                <Stack spacing={2} divider={<Divider flexItem />}>
                  {items.map((item, idx) => {
                    const e = (f: string) => errors[`items.${idx}.${f}`];
                    return (
                      <Box key={item.key}>
                        <Stack direction="row" sx={{ alignItems: 'center', justifyContent: 'space-between', mb: 1.5 }}>
                          <Typography variant="body2" sx={{ color: 'text.secondary', fontWeight: 600 }}>
                            Product {idx + 1}
                          </Typography>
                          <Tooltip title={items.length === 1 ? 'An order needs at least one product' : 'Remove product'}>
                            <span>
                              <IconButton
                                aria-label={`Remove product ${idx + 1}`}
                                disabled={items.length === 1}
                                onClick={() => setItems((l) => l.filter((i) => i.key !== item.key))}
                              >
                                <DeleteOutline />
                              </IconButton>
                            </span>
                          </Tooltip>
                        </Stack>
                        <Grid container spacing={2}>
                          <Grid size={{ xs: 12, sm: 6 }}>
                            <Autocomplete
                              options={productOptions}
                              value={item.productName || null}
                              onChange={(_, v) => {
                                const picked = suggestions.find((s) => s.name === v);
                                const unit = picked?.unit;
                                // The product's HSN code from the product list; it can be changed for this order.
                                updateItem(item.key, { productName: v ?? '', ...(unit && units.includes(unit) ? { unit } : {}), ...(picked ? { hsnCode: picked.hsCode ?? '' } : {}) });
                              }}
                              noOptionsText="No matching product. Ask MD/Admin to add it."
                              renderInput={(p) => (
                                <TextField
                                  {...p}
                                  label="Product"
                                  required
                                  placeholder="Choose a product"
                                  error={!!e('productName')}
                                  helperText={e('productName') ?? (idx === 0 ? 'Not in the list? MD/Admin adds new products.' : undefined)}
                                />
                              )}
                            />
                          </Grid>
                          <Grid size={{ xs: 6, sm: 3 }}>
                            <NumberField label="Quantity" required value={item.quantity} onChange={(ev) => updateItem(item.key, { quantity: ev.target.value })} error={!!e('quantity')} helperText={e('quantity')} />
                          </Grid>
                          <Grid size={{ xs: 6, sm: 3 }}>
                            <TextField select label="Unit" value={item.unit} onChange={(ev) => updateItem(item.key, { unit: ev.target.value })} error={!!e('unit')} helperText={e('unit')}>
                              {units.map((u) => (
                                <MenuItem key={u} value={u}>
                                  {u}
                                </MenuItem>
                              ))}
                            </TextField>
                          </Grid>
                          {item.unit !== 'MT' && (
                            <Grid size={{ xs: 12, sm: 6 }}>
                              <NumberField
                                label="Quantity in metric tons"
                                value={item.quantityMt}
                                onChange={(ev) => updateItem(item.key, { quantityMt: ev.target.value })}
                                helperText={e('quantityMt') ?? 'Optional, for MT reporting'}
                                error={!!e('quantityMt')}
                                slotProps={{ input: { endAdornment: <InputAdornment position="end">MT</InputAdornment> } }}
                              />
                            </Grid>
                          )}
                          <Grid size={{ xs: 12, sm: 6 }}>
                            <NumberField
                              label={`Unit price (${symbol} per ${item.unit})`}
                              required
                              value={item.unitPrice}
                              onChange={(ev) => updateItem(item.key, { unitPrice: ev.target.value })}
                              error={!!e('unitPrice')}
                              helperText={e('unitPrice') ?? `Line total: ${money(totals.lines[idx] ?? 0)}`}
                            />
                          </Grid>
                          <Grid size={{ xs: 12, sm: 6 }}>
                            <TextField
                              label="HSN code"
                              value={item.hsnCode}
                              onChange={(ev) => updateItem(item.key, { hsnCode: ev.target.value })}
                              error={!!e('hsnCode')}
                              helperText={e('hsnCode')}
                              slotProps={{ htmlInput: { maxLength: 20 } }}
                            />
                          </Grid>
                          <Grid size={12}>
                            <TextField label="Specification" multiline minRows={1} value={item.specification} onChange={(ev) => updateItem(item.key, { specification: ev.target.value })} placeholder="Grade, size, moisture, packing, etc." />
                          </Grid>
                        </Grid>
                      </Box>
                    );
                  })}
                </Stack>
                <Button startIcon={<AddOutlined />} onClick={() => setItems((l) => [...l, emptyItem()])} sx={{ mt: 2 }}>
                  Add product
                </Button>
              </CardContent>
            </Card>

            {/* Amounts and payment terms */}
            <Card>
              <CardContent>
                <Typography variant="subtitle1" sx={{ mb: 2 }}>
                  Amounts & payment terms
                </Typography>
                <Grid container spacing={2}>
                  <Grid size={{ xs: 12, sm: 6 }}>
                    <NumberField
                      label={`Advance amount (${symbol})`}
                      value={advanceAmount}
                      onChange={(e) => setAdvanceAmount(e.target.value)}
                      error={!!errors.advanceAmount}
                      helperText={errors.advanceAmount ?? (totals.percent ? `${totals.percent}% of the order total` : 'Optional. Leave empty if no advance is agreed.')}
                    />
                  </Grid>
                  <Grid size={{ xs: 12, sm: 6 }}>
                    <NumberField
                      label={`Balance amount (${symbol})`}
                      value={balanceOverride ?? String(totals.auto)}
                      onChange={(e) => setBalanceOverride(e.target.value)}
                      error={!!errors.balanceAmount}
                      helperText={
                        errors.balanceAmount ??
                        (balanceOverride === null ? (
                          'Order total minus advance. Change it if the amount payable is different.'
                        ) : (
                          <>
                            Entered manually.{' '}
                            <Link component="button" type="button" onClick={() => setBalanceOverride(null)}>
                              Use total minus advance ({money(totals.auto)})
                            </Link>
                          </>
                        ))
                      }
                    />
                  </Grid>
                  <Grid size={12}>
                    <TextField label="Payment terms" multiline minRows={2} value={paymentTerms} onChange={(e) => setPaymentTerms(e.target.value)} placeholder="e.g. 30% advance by TT, balance after gate-in, before BL release" />
                  </Grid>
                  <Grid size={12}>
                    <TextField label="Remarks" multiline minRows={2} value={remarks} onChange={(e) => setRemarks(e.target.value)} />
                  </Grid>
                </Grid>
              </CardContent>
            </Card>

            {!editId && (
              <>
                {/* Advance payment reported by customer */}
                <Card>
                  <CardContent>
                    <FormControlLabel
                      control={<Switch checked={advanceOn} disabled={advanceRequired} onChange={(e) => setRecordAdvance(e.target.checked)} />}
                      label={<Typography variant="subtitle1">Advance payment and SWIFT copy</Typography>}
                    />
                    <Typography variant="body2" sx={{ color: 'text.secondary', ml: 6.5, mt: -0.5 }}>
                      {advanceRequired
                        ? 'Mandatory because an advance amount is entered. Accounts approves the advance from this payment and its SWIFT copy.'
                        : 'No advance amount is entered above. Switch on only if the customer has paid an advance.'}
                    </Typography>
                    <Collapse in={advanceOn} unmountOnExit>
                      <Grid container spacing={2} sx={{ mt: 1 }}>
                        <Grid size={{ xs: 12, sm: 6 }}>
                          <NumberField
                            label={`Amount received (${symbol})`}
                            required
                            value={adv.amount}
                            placeholder={advanceRequired ? String(totals.advance) : undefined}
                            onChange={(e) => setAdv({ ...adv, amount: e.target.value })}
                            error={!!errors.amount}
                            helperText={errors.amount ?? (totals.advance > 0 ? `Advance payable: ${money(totals.advance)}. If left empty, this amount is used. Enter what was actually received.` : 'Enter what was actually received.')}
                          />
                        </Grid>
                        <Grid size={{ xs: 12, sm: 6 }}>
                          <TextField label="Payment date" type="date" value={adv.paymentDate} onChange={(e) => setAdv({ ...adv, paymentDate: e.target.value })} error={!!errors.paymentDate} helperText={errors.paymentDate} slotProps={{ inputLabel: { shrink: true } }} />
                        </Grid>
                        <Grid size={{ xs: 12, sm: 6 }}>
                          <TextField label="Bank reference / UTR / SWIFT" value={adv.bankReference} onChange={(e) => setAdv({ ...adv, bankReference: e.target.value })} />
                        </Grid>
                        <Grid size={{ xs: 12, sm: 6 }}>
                          <TextField label="Customer's bank" value={adv.payerBank} onChange={(e) => setAdv({ ...adv, payerBank: e.target.value })} />
                        </Grid>
                        <Grid size={12}>
                          <FilePicker
                            label="Attach SWIFT copy"
                            hint="Required: PDF or image"
                            files={files.ADVANCE_VOUCHER}
                            onChange={(f) => setFiles({ ...files, ADVANCE_VOUCHER: f })}
                            onError={(m) => toast(m, 'error')}
                          />
                        </Grid>
                      </Grid>
                    </Collapse>
                  </CardContent>
                </Card>

                {/* Attachments: PI and Quotation are required */}
                <Card id="order-documents">
                  <CardContent>
                    <Typography variant="subtitle1" sx={{ mb: 2 }}>
                      Documents
                    </Typography>
                    {missingFiles.length > 0 && (
                      <Alert severity="error" sx={{ mb: 2 }}>
                        Attach these before submitting the order: {missingFiles.join(', ')}.
                      </Alert>
                    )}
                    <Stack spacing={2}>
                      <FilePicker label="Attach PI" hint="Required" files={files.PI} onChange={(f) => setFiles({ ...files, PI: f })} onError={(m) => toast(m, 'error')} />
                      <FilePicker label="Attach quotation" hint="Required" files={files.QUOTATION} onChange={(f) => setFiles({ ...files, QUOTATION: f })} onError={(m) => toast(m, 'error')} />
                    </Stack>
                    <Typography variant="body2" sx={{ color: 'text.secondary', mt: 2 }}>
                      PDF, images, Word or Excel. Up to 15 MB each.
                    </Typography>
                  </CardContent>
                </Card>
              </>
            )}

            {/* Shipping and production: last on the form, every field required */}
            <Card id="shipping-production" sx={{ scrollMarginTop: 80 }}>
              <CardContent>
                <Typography variant="subtitle1">Shipping & production</Typography>
                <Typography variant="body2" sx={{ color: 'text.secondary', mb: 2 }}>
                  Every field in this section is required.
                </Typography>
                <Grid container spacing={2}>
                  <Grid size={{ xs: 12, sm: 6 }}>
                    <TextField
                      select
                      required
                      label="Incoterm"
                      value={incoterm}
                      onChange={(e) => setIncoterm(e.target.value)}
                      error={!!errors.incoterm}
                      helperText={
                        errors.incoterm ??
                        (!incoterm
                          ? undefined
                          : freightIncluded
                            ? 'Sea freight included: a shipping charge can be entered here. It is optional.'
                            : 'Sea freight not included: no shipping charge on this order.')
                      }
                    >
                      {withSaved(options.INCOTERM, incoterm).map((o) => (
                        <MenuItem key={o} value={o}>
                          {o}
                        </MenuItem>
                      ))}
                    </TextField>
                  </Grid>
                  {shippingOn && (
                    <Grid size={{ xs: 12, sm: 6 }}>
                      <NumberField
                        id="shipping-charge"
                        label={`Shipping charge (${symbol})`}
                        value={shippingCharge}
                        onChange={(e) => setShippingCharge(e.target.value)}
                        error={!!errors.shippingCharge}
                        helperText={errors.shippingCharge ?? 'Optional. Added to the order total.'}
                      />
                    </Grid>
                  )}
                  <Grid size={{ xs: 12, sm: 6 }}>
                    <TextField
                      select
                      required
                      label="Manufacturing unit"
                      value={manufacturingUnit}
                      onChange={(e) => setManufacturingUnit(e.target.value)}
                      error={!!errors.manufacturingUnit}
                      helperText={errors.manufacturingUnit ?? 'Only the QC and Packaging teams of this unit get the order'}
                    >
                      {withSaved(options.MANUFACTURING_UNIT, manufacturingUnit).map((o) => (
                        <MenuItem key={o} value={o}>
                          {o}
                        </MenuItem>
                      ))}
                    </TextField>
                  </Grid>
                  <Grid size={{ xs: 12, sm: 6 }}>
                    <TextField required label="Country of destination" value={destinationCountry} onChange={(e) => setDestinationCountry(e.target.value)} error={!!errors.destinationCountry} helperText={errors.destinationCountry ?? 'Where the consignee receives the goods'} />
                  </Grid>
                  <Grid size={{ xs: 12, sm: 6 }}>
                    <TextField required label="Port of destination" value={destinationPort} onChange={(e) => setDestinationPort(e.target.value)} error={!!errors.destinationPort} helperText={errors.destinationPort} />
                  </Grid>
                  <Grid size={{ xs: 12, sm: 6 }}>
                    <TextField
                      required
                      label="No. of containers (whole order)"
                      disabled={laterShipment}
                      value={containersTotal}
                      onChange={(e) => setContainersTotal(e.target.value)}
                      error={!!errors.containersTotal}
                      helperText={errors.containersTotal ?? (laterShipment ? 'Set on the first shipment of the order' : 'All containers of this PI, also when they ship in parts')}
                      slotProps={{ htmlInput: { inputMode: 'numeric' } }}
                    />
                  </Grid>
                  <Grid size={{ xs: 12, sm: 6 }}>
                    <TextField
                      label="Containers in this shipment"
                      value={shipmentContainers}
                      placeholder={laterShipment ? undefined : containersTotal}
                      onChange={(e) => setShipmentContainers(e.target.value)}
                      error={!!errors.shipmentContainers}
                      helperText={
                        errors.shipmentContainers ??
                        (shipmentOfId && parent.data
                          ? `${parent.data.shipment.containersLeft} of the order's ${parent.data.shipment.containersTotal} containers are not in a shipment yet.`
                          : 'Leave empty when everything ships together. When the order goes in parts, enter this shipment’s containers and only its products and amounts above; add the next shipment from the order page.')
                      }
                      slotProps={{ htmlInput: { inputMode: 'numeric' }, inputLabel: { shrink: true } }}
                    />
                  </Grid>
                  <Grid size={12}>
                    <Typography variant="body2" sx={{ color: errors.packagingTypes ? 'error.main' : 'text.secondary', fontWeight: 600 }}>
                      Packaging method *
                    </Typography>
                    <Stack direction="row" sx={{ flexWrap: 'wrap', columnGap: 2 }}>
                      {withSaved(options.PACKAGING_TYPE, ...packagingTypes).map((o) => (
                        <FormControlLabel
                          key={o}
                          label={o}
                          control={
                            <Checkbox
                              checked={packagingTypes.includes(o)}
                              onChange={(e) => setPackagingTypes((list) => (e.target.checked ? [...list, o] : list.filter((x) => x !== o)))}
                            />
                          }
                        />
                      ))}
                    </Stack>
                    <Typography variant="body2" sx={{ color: errors.packagingTypes ? 'error.main' : 'text.secondary' }}>
                      {errors.packagingTypes ?? 'Tick all that apply. The Packaging team sees this and cannot change it.'}
                    </Typography>
                  </Grid>
                  <Grid size={12}>
                    <TextField
                      required
                      label="Pre-production remarks / instructions"
                      multiline
                      minRows={2}
                      value={preProductionRemarks}
                      onChange={(e) => setPreProductionRemarks(e.target.value)}
                      error={!!errors.preProductionRemarks}
                      helperText={errors.preProductionRemarks ?? 'Shown to the QC / Production and Packaging teams. Do not write prices here.'}
                    />
                  </Grid>
                </Grid>
              </CardContent>
            </Card>
          </Stack>
        </Grid>

        {/* Summary */}
        <Grid size={{ xs: 12, md: 4 }} sx={{ position: { md: 'sticky' }, top: { md: 88 } }}>
          <Card>
            <CardContent>
              <Typography variant="subtitle1" sx={{ mb: 2 }}>
                Summary
              </Typography>
              <Stack spacing={1.25}>
                <Row label={`Products (${items.length})`} value={money(totals.products)} />
                {totals.shipping > 0 && <Row label="Shipping charge" value={money(totals.shipping)} />}
                <Divider />
                <Row label="Order total" value={money(totals.total)} strong />
                <Divider />
                <Row label={`Advance${totals.percent ? ` (${totals.percent}%)` : ''}`} value={totals.advance > 0 ? money(totals.advance) : 'None'} />
                <Row label="Balance payable" value={money(totals.balance)} />
              </Stack>
              {missingFiles.length > 0 && (
                <Alert severity="error" sx={{ mt: 2 }}>
                  Attach: {missingFiles.join(', ')}.
                </Alert>
              )}
              <Button type="submit" variant="contained" size="large" fullWidth loading={submitting} sx={{ mt: 3, minHeight: 40 }}>
                {editId ? 'Save changes' : shipmentOfId ? 'Register shipment & send to Accounts' : 'Create order & send to Accounts'}
              </Button>
              {!editId && (
                <Typography variant="body2" sx={{ color: 'text.secondary', mt: 1.5 }}>
                  You can still edit the order until Accounts approves the advance payment.
                </Typography>
              )}
            </CardContent>
          </Card>
        </Grid>
      </Grid>
    </Box>
  );
}

function Row({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <Stack direction="row" sx={{ justifyContent: 'space-between', gap: 2 }}>
      <Typography sx={{ color: strong ? 'text.primary' : 'text.secondary', fontWeight: strong ? 600 : 400 }}>{label}</Typography>
      <Typography sx={{ fontWeight: strong ? 700 : 500, fontSize: strong ? 18 : undefined }}>{value}</Typography>
    </Stack>
  );
}

function NotFoundAlert() {
  const navigate = useNavigate();
  return (
    <Alert severity="warning" action={<Button color="inherit" size="small" onClick={() => navigate('/sales/orders')}>My orders</Button>}>
      This order link is not valid.
    </Alert>
  );
}
