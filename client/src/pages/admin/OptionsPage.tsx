/**
 * MD/Admin: the dropdown lists used on orders (Incoterm, Manufacturing unit, Packaging type, BL type and the
 * standard pre-shipment documents). Orders keep the value they were saved with, so a change here only
 * affects what can be chosen from now on.
 */
import { useState, type FormEvent } from 'react';
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import {
  Box,
  Button,
  Card,
  CardContent,
  Chip,
  Dialog,
  DialogActions,
  DialogContent,
  DialogTitle,
  Divider,
  Grid,
  IconButton,
  Skeleton,
  Stack,
  Switch,
  TextField,
  Tooltip,
  Typography,
} from '@mui/material';
import AddOutlined from '@mui/icons-material/AddOutlined';
import EditOutlined from '@mui/icons-material/EditOutlined';
import DeleteOutlineOutlined from '@mui/icons-material/DeleteOutlineOutlined';
import { api } from '../../lib/api';
import { fieldErrors, formError } from '../../lib/formErrors';
import PageHeader from '../../components/PageHeader';
import ErrorState from '../../components/ErrorState';
import { useConfirm, useToast } from '../../components/useToast';

type Option = { id: number; listKey: string; label: string; sortOrder: number; isActive: boolean; needsShipping: boolean };
type ListDef = { key: string; title: string; hint: string };

// Also refreshes the forms that read ['options'].
const KEY = ['options'] as const;
const useManaged = () =>
  useQuery({ queryKey: [...KEY, 'manage'], queryFn: () => api<{ lists: ListDef[]; options: Option[] }>('/options/manage') });

function useOptionAction() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (a: { add: { listKey: string; label: string } } | { update: { id: number; label?: string; isActive?: boolean; needsShipping?: boolean } } | { remove: number }) =>
      'add' in a
        ? api('/options', { method: 'POST', body: JSON.stringify(a.add) })
        : 'remove' in a
          ? api(`/options/${a.remove}`, { method: 'DELETE' })
          : api(`/options/${a.update.id}`, { method: 'PATCH', body: JSON.stringify({ label: a.update.label, isActive: a.update.isActive, needsShipping: a.update.needsShipping }) }),
    onSuccess: () => qc.invalidateQueries({ queryKey: KEY }),
  });
}

export default function OptionsPage() {
  const { data, isPending, error, refetch } = useManaged();
  return (
    <Box>
      <PageHeader
        overline="Administration"
        title="Dropdown lists"
        subtitle="The choices staff see on orders. A change here applies to new entries; orders already saved keep their value."
      />
      {error && <ErrorState error={error} onRetry={() => refetch()} />}
      <Grid container spacing={2}>
        {isPending &&
          Array.from({ length: 4 }).map((_, i) => (
            <Grid key={i} size={{ xs: 12, md: 6 }}>
              <Skeleton variant="rounded" height={260} />
            </Grid>
          ))}
        {data?.lists.map((list) => (
          <Grid key={list.key} size={{ xs: 12, md: 6 }}>
            <ListCard list={list} options={data.options.filter((o) => o.listKey === list.key)} />
          </Grid>
        ))}
      </Grid>
    </Box>
  );
}

function ListCard({ list, options }: { list: ListDef; options: Option[] }) {
  const run = useOptionAction();
  const toast = useToast();
  const confirm = useConfirm();
  const [label, setLabel] = useState('');
  const [editing, setEditing] = useState<Option | null>(null);
  const onError = (e: unknown) => toast(fieldErrors(e).label ?? formError(e) ?? 'Could not save', 'error');

  function add(e: FormEvent) {
    e.preventDefault();
    if (!label.trim()) return;
    run.mutate({ add: { listKey: list.key, label: label.trim() } }, { onSuccess: () => { setLabel(''); toast('Added'); }, onError });
  }

  async function remove(o: Option) {
    const ok = await confirm({
      title: `Delete "${o.label}"?`,
      message: 'It can no longer be chosen. Orders that already use it keep it.',
      confirmLabel: 'Delete',
      danger: true,
    });
    if (ok) run.mutate({ remove: o.id }, { onSuccess: () => toast(`${o.label} deleted`), onError });
  }

  return (
    <Card sx={{ height: '100%' }}>
      <CardContent>
        <Typography variant="subtitle1">
          {list.title} ({options.filter((o) => o.isActive).length})
        </Typography>
        <Typography variant="body2" sx={{ color: 'text.secondary', mb: 1 }}>
          {list.hint}
        </Typography>
        {!options.length && <Typography sx={{ color: 'text.secondary', py: 1 }}>Nothing in this list yet.</Typography>}
        <Stack divider={<Divider />}>
          {options.map((o) => (
            <Stack key={o.id} direction="row" sx={{ alignItems: 'center', py: 0.5, gap: 0.5 }}>
              <Typography sx={{ flex: 1, minWidth: 0, wordBreak: 'break-word', color: o.isActive ? 'text.primary' : 'text.disabled', fontWeight: 500 }}>
                {o.label}
                {!o.isActive && ' (hidden)'}
              </Typography>
              {/* Incoterms: is sea freight included? If yes, the order form offers a shipping charge (optional). */}
              {list.key === 'INCOTERM' && (
                <Tooltip title={o.needsShipping ? 'Orders can carry a shipping charge (optional). Click to change.' : 'No shipping charge on orders with this incoterm. Click to change.'}>
                  <Chip
                    size="small"
                    clickable
                    disabled={run.isPending}
                    color={o.needsShipping ? 'primary' : 'default'}
                    variant={o.needsShipping ? 'filled' : 'outlined'}
                    label={o.needsShipping ? 'Freight included' : 'Freight not included'}
                    onClick={() => run.mutate({ update: { id: o.id, needsShipping: !o.needsShipping } }, { onError })}
                    aria-pressed={o.needsShipping}
                  />
                </Tooltip>
              )}
              <Tooltip title={o.isActive ? 'Shown in forms. Switch off to hide.' : 'Hidden. Switch on to show again.'}>
                <Switch
                  size="small"
                  checked={o.isActive}
                  disabled={run.isPending}
                  onChange={() => run.mutate({ update: { id: o.id, isActive: !o.isActive } }, { onError })}
                  slotProps={{ input: { 'aria-label': `${o.label}: shown in forms` } }}
                />
              </Tooltip>
              <Tooltip title="Rename">
                <IconButton size="small" aria-label={`Rename ${o.label}`} onClick={() => setEditing(o)}>
                  <EditOutlined fontSize="small" />
                </IconButton>
              </Tooltip>
              <Tooltip title="Delete">
                <IconButton size="small" aria-label={`Delete ${o.label}`} onClick={() => remove(o)}>
                  <DeleteOutlineOutlined fontSize="small" />
                </IconButton>
              </Tooltip>
            </Stack>
          ))}
        </Stack>
        <Stack component="form" onSubmit={add} direction="row" spacing={1} sx={{ mt: 1.5, alignItems: 'flex-end' }}>
          <TextField size="small" label="Add to this list" value={label} onChange={(e) => setLabel(e.target.value)} slotProps={{ htmlInput: { maxLength: 100 } }} />
          <Button type="submit" variant="outlined" startIcon={<AddOutlined />} disabled={!label.trim() || run.isPending} sx={{ flexShrink: 0, minHeight: 40 }}>
            Add
          </Button>
        </Stack>
      </CardContent>
      {editing && <RenameDialog key={editing.id} option={editing} onClose={() => setEditing(null)} />}
    </Card>
  );
}

function RenameDialog({ option, onClose }: { option: Option; onClose: () => void }) {
  const [label, setLabel] = useState(option.label);
  const run = useOptionAction();
  const toast = useToast();
  const errors = fieldErrors(run.error);
  function onSubmit(e: FormEvent) {
    e.preventDefault();
    run.mutate({ update: { id: option.id, label: label.trim() } }, { onSuccess: () => { toast('Renamed'); onClose(); } });
  }
  return (
    <Dialog open onClose={onClose} maxWidth="xs" fullWidth slotProps={{ paper: { component: 'form', onSubmit, noValidate: true } as object }}>
      <DialogTitle>Rename</DialogTitle>
      <DialogContent>
        <TextField
          label="Name"
          autoFocus
          value={label}
          onChange={(e) => setLabel(e.target.value)}
          error={!!errors.label || (!!run.error && !errors.label)}
          helperText={errors.label ?? (run.error ? formError(run.error) : 'Orders already saved keep the old name.')}
          sx={{ mt: 1 }}
          slotProps={{ htmlInput: { maxLength: 100 } }}
        />
      </DialogContent>
      <DialogActions sx={{ px: 3, pb: 2.5 }}>
        <Button color="inherit" onClick={onClose}>
          Cancel
        </Button>
        <Button type="submit" variant="contained" loading={run.isPending} disabled={!label.trim()}>
          Save
        </Button>
      </DialogActions>
    </Dialog>
  );
}
