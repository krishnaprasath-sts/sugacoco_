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

const UNITS = ['MT', 'KG', 'Bags', 'Cartons', 'Pcs', 'Litres'];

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
  // Active products, plus any older product already saved on the order being edited.
  const productOptions = useMemo(() => {
    const names = suggestions.map((s) => s.name);
    for (const i of existing.data?.items ?? []) if (!names.includes(i.productName)) names.push(i.productName);
    return names;
  }, [suggestions, existing.data]);
  const preselectId = editId ? null : Number(search.get('customerId')) || null;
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
  const options = useOptions();
  // CIF, DAP, DDP: sea freight is included, so the shipping charge is required. Not for FOB.
  const savedOrder = existing.data?.order;
  const freightIncluded = useShippingIncoterms().includes(incoterm) || (!!savedOrder?.freightIncluded && savedOrder.incoterm === incoterm);
  // "Shipping charges" toggle: always on for CIF / DAP / DDP (mandatory), the user's choice for FOB.
  const [shippingToggle, setShippingToggle] = useState(false);
  // Also on when the server asks for the charge (e.g. an incoterm was flagged a moment ago), so its message has a field to show on.
  const shippingOn = freightIncluded || shippingToggle || !!fieldErrors(save.error).shippingCharge;
  const [shippingMissing, setShippingMissing] = useState(false);
  /** Files that must be chosen before a new order can be submitted. */
  const [missingFiles, setMissingFiles] = useState<string[]>([]);

  // Create only: advance payment already reported + files
  const [recordAdvance, setRecordAdvance] = useState(false);
  const [adv, setAdv] = useState({ amount: '', paymentDate: today(), bankReference: '', payerBank: '', remarks: '' });
  const [files, setFiles] = useState<Record<'QUOTATION' | 'PI' | 'ADVANCE_VOUCHER', File[]>>({ QUOTATION: [], PI: [], ADVANCE_VOUCHER: [] });
  const [initialized, setInitialized] = useState(!editId);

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

  // Edit: copy the saved order into the form once.
  useEffect(() => {
    if (!editId || initialized || !existing.data || !existing.isFetchedAfterMount) return;
    const { order, items: saved, customer: savedCustomer } = existing.data;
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
    setShippingCharge(num(order.shippingCharge));
    setShippingToggle(Number(order.shippingCharge ?? 0) > 0);
    setAdvanceAmount(num(order.advanceAmount));
    const auto = Math.max(0, round2(Number(order.totalValue ?? 0) - Number(order.advanceAmount ?? 0) - Number(order.creditAppliedAmount ?? 0)));
    if (Math.abs(auto - Number(order.balanceAmount ?? 0)) >= 0.005) setBalanceOverride(String(Number(order.balanceAmount)));
    setPaymentTerms(order.paymentTerms ?? '');
    setRemarks(order.remarks ?? '');
    setIncoterm(order.incoterm ?? '');
    setManufacturingUnit(order.manufacturingUnit ?? '');
    setDestinationCountry(order.destinationCountry ?? '');
    setDestinationPort(order.destinationPort ?? '');
    setPreProductionRemarks(order.preProductionRemarks ?? '');
    setPackagingTypes(order.packagingTypes ?? []);
    setInitialized(true);
  }, [editId, initialized, existing.data, existing.isFetchedAfterMount]);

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
    const notNumber = (v: string | null) => !!v && v.trim() !== '' && Number.isNaN(parseNum(v));
    const bad: Record<string, string> = {};
    if (shippingOn && notNumber(shippingCharge)) bad.shippingCharge = 'Enter a number only, e.g. 1250.50';
    if (notNumber(advanceAmount)) bad.advanceAmount = 'Enter a number only, e.g. 1250.50';
    if (notNumber(balanceOverride)) bad.balanceAmount = 'Enter a number only, e.g. 1250.50';
    if (advanceOn && notNumber(adv.amount)) bad.amount = 'Enter a number only, e.g. 1250.50';
    setTypos(bad);
    if (Object.keys(bad).length) {
      window.scrollTo({ top: 0, behavior: 'smooth' });
      return;
    }
    // With shipping charges switched on (always for CIF / DAP / DDP) the amount must be entered.
    if (shippingOn && !(parseNum(shippingCharge) > 0)) {
      setShippingMissing(true);
      document.getElementById('shipping-charge')?.scrollIntoView({ behavior: 'smooth', block: 'center' });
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
    } catch {
      window.scrollTo({ top: 0, behavior: 'smooth' });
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
    else toast('Order created and sent to Accounts for advance verification');
    navigate(`/orders/${orderId}`);
  }

  if (badId) return <NotFoundAlert />;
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
        back={editId ? { to: `/orders/${editId}`, label: 'Back to order' } : undefined}
        overline="Orders"
        title={editId ? `Edit ${existing.data?.order.orderNo}` : 'Create Order / PI'}
        subtitle={editId ? 'Changes are recorded in the order history.' : 'Register the PI approved by the customer. It goes to Accounts for advance verification.'}
      />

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
                  <CustomerPicker value={customer} onChange={chooseCustomer} error={errors.customerId} />
                  {customer && selectedCustomer.data?.customer.id === customer.id && selectedCustomer.data.credit.some((c) => Number(c.available) > 0) && (
                    <Alert severity="info">
                      This customer has available credit:{' '}
                      {selectedCustomer.data.credit.map((c) => formatMoney(c.available, c.currency)).join(', ')}. After you create the order, use
                      “Use customer credit” in its Payment card. Accounts verifies it.
                    </Alert>
                  )}
                  <Grid container spacing={2}>
                    <Grid size={{ xs: 12, sm: CURRENCIES.length > 1 ? 5 : 6 }}>
                      <TextField label="PI number" required value={piNumber} onChange={(e) => setPiNumber(e.target.value)} error={!!errors.piNumber} helperText={errors.piNumber} />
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
                                updateItem(item.key, { productName: v ?? '', ...(unit && UNITS.includes(unit) ? { unit } : {}), ...(picked ? { hsnCode: picked.hsCode ?? '' } : {}) });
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
                            <TextField select label="Unit" value={item.unit} onChange={(ev) => updateItem(item.key, { unit: ev.target.value })}>
                              {UNITS.map((u) => (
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

            {/* Shipment and production */}
            <Card>
              <CardContent>
                <Typography variant="subtitle1" sx={{ mb: 2 }}>
                  Shipment & production
                </Typography>
                <Grid container spacing={2}>
                  <Grid size={{ xs: 12, sm: 6 }}>
                    <TextField
                      select
                      label="Incoterm"
                      value={incoterm}
                      onChange={(e) => {
                        setIncoterm(e.target.value);
                        setShippingMissing(false);
                      }}
                      error={!!errors.incoterm}
                      helperText={
                        errors.incoterm ??
                        (!incoterm ? undefined : freightIncluded ? 'Sea freight charges included: shipping charges are switched on below.' : 'Sea freight charges not included.')
                      }
                    >
                      <MenuItem value="">Not set</MenuItem>
                      {withSaved(options.INCOTERM, incoterm).map((o) => (
                        <MenuItem key={o} value={o}>
                          {o}
                        </MenuItem>
                      ))}
                    </TextField>
                  </Grid>
                  <Grid size={{ xs: 12, sm: 6 }}>
                    <TextField
                      select
                      label="Manufacturing unit"
                      value={manufacturingUnit}
                      onChange={(e) => setManufacturingUnit(e.target.value)}
                      error={!!errors.manufacturingUnit}
                      helperText={errors.manufacturingUnit ?? 'The unit that will produce this order'}
                    >
                      <MenuItem value="">Not set</MenuItem>
                      {withSaved(options.MANUFACTURING_UNIT, manufacturingUnit).map((o) => (
                        <MenuItem key={o} value={o}>
                          {o}
                        </MenuItem>
                      ))}
                    </TextField>
                  </Grid>
                  <Grid size={{ xs: 12, sm: 6 }}>
                    <TextField label="Country of destination" value={destinationCountry} onChange={(e) => setDestinationCountry(e.target.value)} error={!!errors.destinationCountry} helperText={errors.destinationCountry ?? 'Where the consignee receives the goods'} />
                  </Grid>
                  <Grid size={{ xs: 12, sm: 6 }}>
                    <TextField label="Port of destination" value={destinationPort} onChange={(e) => setDestinationPort(e.target.value)} error={!!errors.destinationPort} helperText={errors.destinationPort} />
                  </Grid>
                  <Grid size={12}>
                    <Typography variant="body2" sx={{ color: 'text.secondary', fontWeight: 600 }}>
                      Packaging type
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
                      label="Pre-production remarks / instructions"
                      multiline
                      minRows={2}
                      value={preProductionRemarks}
                      onChange={(e) => setPreProductionRemarks(e.target.value)}
                      helperText="Shown to the QC / Production and Packaging teams. Do not write prices here."
                    />
                  </Grid>
                </Grid>
              </CardContent>
            </Card>

            {/* Amounts and payment terms */}
            <Card>
              <CardContent>
                <Typography variant="subtitle1" sx={{ mb: 2 }}>
                  Amounts & payment terms
                </Typography>
                <Grid container spacing={2}>
                  <Grid size={12}>
                    <FormControlLabel
                      control={
                        <Switch
                          checked={shippingOn}
                          disabled={freightIncluded}
                          onChange={(e) => {
                            setShippingToggle(e.target.checked);
                            setShippingMissing(false);
                          }}
                        />
                      }
                      label={<Typography sx={{ fontWeight: 600 }}>Shipping charges</Typography>}
                    />
                    <Typography variant="body2" sx={{ color: 'text.secondary', ml: 6.5, mt: -0.5 }}>
                      {freightIncluded
                        ? `Mandatory for ${incoterm}: sea freight charges are included.`
                        : incoterm
                          ? `Not necessary for ${incoterm}: sea freight charges are not included. Switch on only if a shipping charge applies.`
                          : 'Mandatory for incoterms that include sea freight (CIF, DAP, DDP). Not necessary for FOB.'}
                    </Typography>
                  </Grid>
                  {shippingOn && (
                    <Grid size={{ xs: 12, sm: 4 }}>
                      <NumberField
                        id="shipping-charge"
                        label={`Shipping charge (${symbol})`}
                        required
                        value={shippingCharge}
                        onChange={(e) => {
                          setShippingCharge(e.target.value);
                          setShippingMissing(false);
                        }}
                        error={!!errors.shippingCharge || shippingMissing}
                        helperText={errors.shippingCharge ?? (shippingMissing ? (freightIncluded ? `Enter the shipping charge. It is mandatory for ${incoterm}.` : 'Enter the shipping charge, or switch shipping charges off') : 'Added to the order total')}
                      />
                    </Grid>
                  )}
                  <Grid size={{ xs: 12, sm: shippingOn ? 4 : 6 }}>
                    <NumberField
                      label={`Advance amount (${symbol})`}
                      value={advanceAmount}
                      onChange={(e) => setAdvanceAmount(e.target.value)}
                      error={!!errors.advanceAmount}
                      helperText={errors.advanceAmount ?? (totals.percent ? `${totals.percent}% of the order total` : 'Optional. Leave empty if no advance is agreed.')}
                    />
                  </Grid>
                  <Grid size={{ xs: 12, sm: shippingOn ? 4 : 6 }}>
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
                {editId ? 'Save changes' : 'Create order & send to Accounts'}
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
