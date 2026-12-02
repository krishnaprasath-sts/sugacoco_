import { lazy, Suspense, type ComponentType, type ReactNode } from 'react';
import { Navigate, Route, Routes } from 'react-router';
import { Box, CircularProgress } from '@mui/material';
import { useMe } from './auth/useAuth';
import type { Permission } from './auth/roles';
import { homePath, NAV_ITEMS, NO_ACCESS_PATH } from './nav/navConfig';
import RequireAuth from './components/RequireAuth';
import AppLayout from './layouts/AppLayout';
// Pages load on demand: each role downloads only its own screens, and the public tracking page stays small.
const named = <T extends Record<string, ComponentType>>(load: () => Promise<T>, name: keyof T) =>
  lazy(() => load().then((m) => ({ default: m[name] as ComponentType })));
const LoginPage = lazy(() => import('./pages/LoginPage'));
const TrackingPage = lazy(() => import('./pages/TrackingPage'));
const PlaceholderPage = lazy(() => import('./pages/PlaceholderPage'));
const NotFoundPage = lazy(() => import('./pages/NotFoundPage'));
const UsersPage = lazy(() => import('./pages/admin/UsersPage'));
const RolesPage = lazy(() => import('./pages/admin/RolesPage'));
const NoAccessPage = lazy(() => import('./pages/NoAccessPage'));
const ProductsPage = lazy(() => import('./pages/admin/ProductsPage'));
const OptionsPage = lazy(() => import('./pages/admin/OptionsPage'));
const VerificationQueuePage = lazy(() => import('./pages/accounts/VerificationQueuePage'));
const FinalVerificationPage = lazy(() => import('./pages/accounts/FinalVerificationPage'));
const CreditsPage = lazy(() => import('./pages/accounts/CreditsPage'));
const QcQueuePage = lazy(() => import('./pages/qc/QcQueuePage'));
const QcSentPage = named(() => import('./pages/qc/QcQueuePage'), 'QcSentPage');
const QcQueueListPage = named(() => import('./pages/qc/QcQueuePage'), 'QcQueueListPage');
const PackagingQueuePage = lazy(() => import('./pages/packaging/PackagingQueuePage'));
const PackagingSentPage = lazy(() => import('./pages/packaging/PackagingSentPage'));
const DocumentationQueuePage = lazy(() => import('./pages/documentation/DocumentationQueuePage'));
const SalesDashboard = lazy(() => import('./pages/sales/SalesDashboard'));
const MyOrdersPage = lazy(() => import('./pages/sales/MyOrdersPage'));
const OrderFormPage = lazy(() => import('./pages/sales/OrderFormPage'));
const CustomersPage = lazy(() => import('./pages/sales/CustomersPage'));
const CustomerDetailPage = lazy(() => import('./pages/sales/CustomerDetailPage'));
const BalancePaymentsPage = lazy(() => import('./pages/sales/BalancePaymentsPage'));
const OrderDetailPage = lazy(() => import('./pages/orders/OrderDetailPage'));
const OrdersListPage = lazy(() => import('./pages/orders/OrdersListPage'));
const AdminOverviewPage = named(() => import('./pages/admin/AdminPages'), 'AdminOverviewPage');
const CancellationsPage = named(() => import('./pages/admin/AdminPages'), 'CancellationsPage');
const PendingActionsPage = named(() => import('./pages/admin/AdminPages'), 'PendingActionsPage');
const AuditLogPage = named(() => import('./pages/reports/ReportsPages'), 'AuditLogPage');
const ReportsPage = named(() => import('./pages/reports/ReportsPages'), 'ReportsPage');
const SalesWiseReportPage = named(() => import('./pages/reports/GroupedReports'), 'SalesWiseReportPage');
const ProductWiseReportPage = named(() => import('./pages/reports/GroupedReports'), 'ProductWiseReportPage');


// Built screens. Any nav path not listed here shows the placeholder.
const PAGES: Record<string, ReactNode> = {
  '/sales': <SalesDashboard />,
  '/sales/orders': <MyOrdersPage />,
  '/sales/orders/new': <OrderFormPage />,
  '/sales/customers': <CustomersPage />,
  '/sales/balance-payments': <BalancePaymentsPage />,
  '/accounts': <VerificationQueuePage />,
  '/accounts/final': <FinalVerificationPage />,
  '/accounts/credits': <CreditsPage />,
  '/accounts/closed': <OrdersListPage overline="Accounts" title="Completed Orders" subtitle="Completed orders and their financial history." statuses={['CLOSED']} />,
  '/qc': <QcQueuePage />,
  '/qc/queue': <QcQueueListPage />,
  '/qc/sent': <QcSentPage />,
  '/packaging': <PackagingQueuePage />,
  '/packaging/sent': <PackagingSentPage />,
  '/documentation': <DocumentationQueuePage />,
  '/documentation/bill-release': <DocumentationQueuePage defaultTab="release" />,
  '/admin': <AdminOverviewPage />,
  '/admin/orders': <OrdersListPage overline="MD / Admin" title="All Orders" subtitle="Every order, read-only. Open one to see its full history or cancel it." />,
  '/admin/pending': <PendingActionsPage />,
  '/admin/customers': <CustomersPage basePath="/admin/customers" readOnly />,
  '/admin/cancellations': <CancellationsPage />,
  '/reports': <ReportsPage />,
  '/reports/sales': <SalesWiseReportPage />,
  '/reports/products': <ProductWiseReportPage />,
  '/admin/audit': <AuditLogPage />,
  '/admin/products': <ProductsPage />,
  '/admin/options': <OptionsPage />,
  '/admin/users': <UsersPage />,
  '/admin/roles': <RolesPage />,
};

/** Pages that aren't menu items (detail and edit screens). Without `perms`, any signed-in user may open them. */
const EXTRA_ROUTES: { path: string; perms?: Permission[]; element: ReactNode }[] = [
  { path: '/orders/:id', element: <OrderDetailPage /> }, // everyone; the API hides what they can't see
  { path: '/sales/orders/:id/edit', perms: ['orders.create'], element: <OrderFormPage /> },
  { path: '/sales/customers/:id', perms: ['customers.manage'], element: <CustomerDetailPage /> },
  { path: '/admin/customers/:id', perms: ['customers.view', 'customers.manage'], element: <CustomerDetailPage basePath="/admin/customers" readOnly /> },
  { path: NO_ACCESS_PATH, element: <NoAccessPage /> },
  // Old report links from before Reports had one shared page.
  { path: '/accounts/reports', element: <Navigate to="/reports" replace /> },
  { path: '/admin/reports', element: <Navigate to="/reports" replace /> },
];

function HomeRedirect() {
  const { data: user, isPending } = useMe();
  if (isPending) {
    return (
      <Box sx={{ minHeight: '100dvh', display: 'grid', placeItems: 'center' }}>
        <CircularProgress aria-label="Loading" />
      </Box>
    );
  }
  return <Navigate to={homePath(user)} replace />;
}

export default function App() {
  return (
    <Suspense fallback={<PageLoader />}>
    <Routes>
      <Route path="/login" element={<LoginPage />} />
      <Route path="/track/:token" element={<TrackingPage />} />
      <Route path="/" element={<HomeRedirect />} />

      <Route element={<RequireAuth />}>
        <Route element={<AppLayout />}>
          {NAV_ITEMS.map((item) => (
            // A page opens only if the role has the item's permission (the API checks again).
            <Route key={item.path} element={<RequireAuth perms={[item.perm]} />}>
              <Route path={item.path} element={PAGES[item.path] ?? <PlaceholderPage item={item} />} />
            </Route>
          ))}
          {EXTRA_ROUTES.map((r) =>
            r.perms ? (
              <Route key={r.path} element={<RequireAuth perms={r.perms} />}>
                <Route path={r.path} element={r.element} />
              </Route>
            ) : (
              <Route key={r.path} path={r.path} element={r.element} />
            ),
          )}
          <Route path="*" element={<NotFoundPage />} />
        </Route>
      </Route>
    </Routes>
    </Suspense>
  );
}

function PageLoader() {
  return (
    <Box sx={{ minHeight: '60dvh', display: 'grid', placeItems: 'center' }}>
      <CircularProgress aria-label="Loading" />
    </Box>
  );
}
