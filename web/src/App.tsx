import { lazy, Suspense, useRef, useState } from "react";
import { Navigate, Route, Routes, useLocation } from "react-router-dom";
import {
  LayoutDashboard,
  Users,
  UserRound,
  Truck,
  Package,
  Boxes,
  ShoppingCart,
  ClipboardList,
  Factory,
  Scissors,
  Calculator,
  Wallet,
  FileText,
  CreditCard,
  BarChart3,
  Settings,
  Menu,
  Search,
  Sun,
  Moon,
  ChevronDown,
} from "lucide-react";
import "./App.css";
import ProtectedRoute from "./features/auth/components/ProtectedRoute";
import { useAuth } from "./features/auth/context/AuthProvider";
import Loader from "./features/auth/components/Loader";
import { useLanguage, LocalizedText } from "./app/providers/LanguageProvider";
import garmentbizIcon from "./assets/garmentbiz-icon.svg";
import { useTheme } from "./app/providers/ThemeProvider";

const MaterialsPage = lazy(() => import("./features/materials/pages/MaterialsPage"));
const SuppliersPage = lazy(() => import("./features/suppliers/pages/SuppliersPage"));
const PurchasesPage = lazy(() => import("./features/purchases/pages/PurchasesPage"));
const CustomersPage = lazy(() => import("./features/customers/pages/CustomersPage"));
const EmployeesPage = lazy(() => import("./features/employees/pages/EmployeesPage"));
const AcceptInvitationPage = lazy(() => import("./features/employees/pages/AcceptInvitationPage"));
const ProductsPage = lazy(() => import("./features/products/pages/ProductsPage"));
const LoginPage = lazy(() => import("./features/auth/pages/LoginPage"));
const RegisterPage = lazy(() => import("./features/auth/pages/RegisterPage"));
const VerifyEmailPage = lazy(() => import("./features/auth/pages/VerifyEmailPage"));
const OrdersPage = lazy(() => import("./features/orders/pages/OrdersPage"));
const ProductionPage = lazy(() => import("./features/production/pages/ProductionPage"));
const InventoryPage = lazy(() => import("./features/inventory/pages/InventoryPage"));
const BillingWorkspacePage = lazy(() => import("./features/invoices/pages/BillingWorkspacePage"));
const ExpensesPage = lazy(() => import("./features/expenses/pages/ExpensesPage"));
const SettingsPage = lazy(() => import("./features/settings/SettingsPage"));
const DashboardPage = lazy(() => import("./features/analytics/pages/DashboardPage"));
const ReportsPage = lazy(() => import("./features/analytics/pages/ReportsPage"));
const InvoicePrintPage = lazy(() => import("./features/invoices/pages/InvoicePrintPage"));

const navigation = [
  { title: "MAIN MENU" },
  { name: "Dashboard", icon: LayoutDashboard },
  { name: "Customers", icon: Users },
  { name: "Employees", icon: UserRound },
  { name: "Suppliers", icon: Truck },
  { name: "Products", icon: Package },
  { title: "INVENTORY" },
  { name: "Materials", icon: Boxes },
  { name: "Inventory", icon: ClipboardList },
  { name: "Stock Movements", icon: ClipboardList },
  { name: "Low Stock", icon: BarChart3 },
  { name: "Purchases", icon: ShoppingCart },
  { title: "OPERATIONS" },
  { name: "Orders", icon: ClipboardList },
  { name: "Production Batches", icon: Factory },
  { name: "Material Usage", icon: Scissors },
  { name: "Production Costing", icon: Calculator },
  { title: "FINANCE" },
  { name: "Expenses", icon: Wallet },
  { name: "Salaries", icon: CreditCard },
  { name: "Invoices", icon: FileText },
  { name: "Payments", icon: CreditCard },
  { name: "Reports", icon: BarChart3 },
  { name: "Settings", icon: Settings },
];

function RouteLoadingFallback({ fullPage = false }: { fullPage?: boolean }) {
  const { t } = useLanguage();
  return (
    <div className={`route-loading${fullPage ? " route-loading-full-page" : ""}`} role="status" aria-live="polite">
      <div className="auth-loader" aria-hidden="true"><span /><span /><span /></div>
      <span>{t("Loading")}</span>
    </div>
  );
}

function AppShell() {
  const { user, membership, logout } = useAuth();
  const { t } = useLanguage();
  const { resolvedTheme, setTheme } = useTheme();
  const [activePage, setActivePage] = useState("Dashboard");
  const [sidebarOpen, setSidebarOpen] = useState(() =>
    typeof window !== "undefined" && window.matchMedia("(min-width: 801px)").matches,
  );
  const [openExpenseFormRequest, setOpenExpenseFormRequest] = useState(false);
  const [orderCreateRequest, setOrderCreateRequest] = useState<{ requestId: number; customerId?: string } | null>(null);
  const orderCreateRequestId = useRef(0);
  const [productionCreateRequest, setProductionCreateRequest] = useState<{ requestId: number; orderId: string } | null>(null);
  const productionCreateRequestId = useRef(0);
  const isEmployee = membership?.role === "EMPLOYEE";
  const employeeAllowedPages = new Set(["Dashboard", "Settings"]);
  const canManageOrders = ["OWNER", "ADMIN", "MANAGER"].includes(membership?.role ?? "");
  const canManageProduction = ["OWNER", "ADMIN", "MANAGER", "PRODUCTION_MANAGER"].includes(membership?.role ?? "");
  const canViewExpenses = ["OWNER", "ADMIN", "ACCOUNTANT", "MANAGER"].includes(membership?.role ?? "");
  const canManageExpenses = ["OWNER", "ADMIN", "ACCOUNTANT"].includes(membership?.role ?? "");

  function navigateToPage(page: string) {
    if (isEmployee && !employeeAllowedPages.has(page)) return;
    setActivePage(page);
    if (window.matchMedia("(max-width: 800px)").matches) setSidebarOpen(false);
  }

  function openDashboardExpenseForm() {
    if (!canManageExpenses) return;
    setOpenExpenseFormRequest(true);
    navigateToPage("Expenses");
  }

  function openOrderCreation(customerId?: string) {
    if (isEmployee || !canManageOrders) return;
    orderCreateRequestId.current += 1;
    setOrderCreateRequest({ requestId: orderCreateRequestId.current, ...(customerId ? { customerId } : {}) });
    navigateToPage("Orders");
  }

  function openProductionForOrder(orderId: string) {
    if (!canManageProduction) return;
    productionCreateRequestId.current += 1;
    setProductionCreateRequest({ requestId: productionCreateRequestId.current, orderId });
    navigateToPage("Production Batches");
  }

  return (
    <div className={`app-shell ${resolvedTheme === "dark" ? "dark" : ""}`}>
      <aside className={`sidebar ${sidebarOpen ? "" : "collapsed"}`}>
        <div className="brand">
          <div className="brand-logo">
            <img src={garmentbizIcon} alt="" aria-hidden="true" />
          </div>
          {sidebarOpen && (
            <div>
              <h2><LocalizedText text={"GarmentBiz"} /></h2>
              <span><LocalizedText text={"ETHIOPIA"} /></span>
            </div>
          )}
        </div>

        <nav className="sidebar-nav">
          {navigation.filter((item) => isEmployee
            ? "name" in item && item.name !== undefined && employeeAllowedPages.has(item.name)
            : !("name" in item) || !item.name || !["Expenses", "Salaries"].includes(item.name) || canViewExpenses).map((item, index) =>
            "title" in item ? (
              sidebarOpen && (
                <div className="nav-heading" key={index}>
                  {t(item.title ?? "")}
                </div>
              )
            ) : (
              <button
                key={item.name}
                className={`nav-item ${activePage === item.name ? "active" : ""}`}
                onClick={() => navigateToPage(item.name)}
                title={t(item.name)}
                aria-label={t(item.name)}
                aria-current={activePage === item.name ? "page" : undefined}>
                <item.icon size={19} />
                {sidebarOpen && <span>{t(item.name)}</span>}
              </button>
            ),
          )}
        </nav>

        {sidebarOpen && (
          <div className="sidebar-footer">
            <div className="business-avatar"><LocalizedText text={"GB"} /></div>
            <div>
              <strong>{membership?.business.name}</strong>
              <span>{t("Business account")}</span>
            </div>
          </div>
        )}
      </aside>

      {sidebarOpen && (
        <button
          className="sidebar-backdrop"
          type="button"
          aria-label={t("Close navigation menu")}
          onClick={() => setSidebarOpen(false)}
        />
      )}

      <main className="main-area">
        <header className="topbar">
          <button
            className="icon-button"
            type="button"
            aria-label={t(sidebarOpen ? "Close navigation menu" : "Open navigation menu")}
            title={t(sidebarOpen ? "Close navigation menu" : "Open navigation menu")}
            onClick={() => setSidebarOpen(!sidebarOpen)}>
            <Menu size={21} aria-hidden="true" />
          </button>

          <div className="breadcrumb">
            <LocalizedText text={"\n            GarmentBiz / "} /><strong>{t(activePage)}</strong>
          </div>

          <div className="topbar-actions">
            {!isEmployee && <div className="search-box">
              <Search size={17} />
              <input placeholder={t("Search anything...")} aria-label={t("Search anything...")} />
            </div>}
            <button
              className="icon-button"
              type="button"
              aria-label={t(resolvedTheme === "dark" ? "Switch to light theme" : "Switch to dark theme")}
              title={t(resolvedTheme === "dark" ? "Switch to light theme" : "Switch to dark theme")}
              onClick={() => setTheme(resolvedTheme === "dark" ? "LIGHT" : "DARK")}>
              {resolvedTheme === "dark" ? <Sun size={19} aria-hidden="true" /> : <Moon size={19} aria-hidden="true" />}
            </button>
            <div className="user-profile">
              <div className="user-avatar">
                {user?.fullName.slice(0, 1).toUpperCase()}
              </div>
              <div className="user-info">
                <strong>{user?.fullName}</strong>
                <span>{t(membership?.role ?? "")}</span>
              </div>
              <ChevronDown size={16} />
              <button
                className="text-button"
                onClick={() => { void logout().catch(() => undefined); }}
              >
                {t("Sign out")}
              </button>
            </div>
          </div>
        </header>

        <section className="page-content">
          <Suspense fallback={<RouteLoadingFallback />}>
            {activePage === "Dashboard" ? (
              <DashboardPage role={membership?.role ?? ""} onRecordExpense={openDashboardExpenseForm} onOpenReports={() => navigateToPage("Reports")} />
            ) : activePage === "Customers" ? (
              <CustomersPage onCreateOrder={(customer) => openOrderCreation(customer.id)} />
            ) : activePage === "Employees" ? (
              <EmployeesPage />
            ) : activePage === "Products" ? (
              <ProductsPage />
            ) : activePage === "Materials" ? (
              <MaterialsPage />
            ) : activePage === "Inventory" ? (
              <InventoryPage />
            ) : activePage === "Low Stock" ? (
              <InventoryPage initialTab="Low Stock" />
            ) : activePage === "Stock Movements" ? (
              <InventoryPage initialTab="History" />
            ) : activePage === "Suppliers" ? (
              <SuppliersPage />
            ) : activePage === "Purchases" ? (
              <PurchasesPage />
            ) : activePage === "Orders" ? (
              <OrdersPage
                createForCustomerRequest={orderCreateRequest}
                onCreateForCustomerRequestHandled={() => setOrderCreateRequest(null)}
                onCreateProduction={(orderId) => openProductionForOrder(orderId)}
              />
            ) : activePage === "Production Batches" ? (
              <ProductionPage
                onCreateOrder={canManageOrders ? () => openOrderCreation() : undefined}
                createForOrderRequest={productionCreateRequest}
                onCreateForOrderRequestHandled={() => setProductionCreateRequest(null)}
              />
            ) : activePage === "Material Usage" ? (
              <ProductionPage initialDetailTab="Materials" />
            ) : activePage === "Production Costing" ? (
              <ProductionPage initialDetailTab="Costing" />
            ) : activePage === "Expenses" ? (
              <ExpensesPage
                openCreateFormRequest={openExpenseFormRequest}
                onCreateFormRequestHandled={() => setOpenExpenseFormRequest(false)}
              />
            ) : activePage === "Salaries" ? (
              <ExpensesPage initialCategory="SALARY" />
            ) : activePage === "Invoices" || activePage === "Payments" ? (
              <BillingWorkspacePage workspace={activePage} onNavigate={navigateToPage} />
            ) : activePage === "Settings" ? (
              <SettingsPage />
            ) : activePage === "Reports" ? (
              <ReportsPage role={membership?.role ?? ""} />
            ) : (
              <div className="page-placeholder">
                <div className="page-icon">
                  <Package size={28} />
                </div>
                <h2>{t(activePage)}</h2>
                <p>{t("This section will be connected to the GarmentBiz database.")}</p>
                <span>{t("Module under development")}</span>
              </div>
            )}
          </Suspense>
        </section>
      </main>
    </div>
  );
}

function AuthRoute({ mode }: { mode: "login" | "register" }) {
  const { status } = useAuth();
  const location = useLocation();

  if (status === "initializing") {
    return <Loader />;
  }
  if (status === "authenticated") {
    const from = (location.state as { from?: { pathname?: string; search?: string; hash?: string } } | null)?.from;
    const destination = from?.pathname
      ? `${from.pathname}${from.search ?? ""}${from.hash ?? ""}`
      : "/app";
    return <Navigate to={destination} replace />;
  }
  return mode === "login" ? <LoginPage /> : <RegisterPage />;
}

function HomeRoute() {
  const { status } = useAuth();

  if (status === "initializing") {
    return <Loader />;
  }
  return <Navigate to={status === "authenticated" ? "/app" : "/login"} replace />;
}

function App() {
  return (
    <Routes>
      <Route path="/login" element={<Suspense fallback={<RouteLoadingFallback fullPage />}><AuthRoute mode="login" /></Suspense>} />
      <Route path="/register" element={<Suspense fallback={<RouteLoadingFallback fullPage />}><AuthRoute mode="register" /></Suspense>} />
      <Route path="/verify-email" element={<Suspense fallback={<RouteLoadingFallback fullPage />}><VerifyEmailPage /></Suspense>} />
      <Route path="/accept-invitation" element={<Suspense fallback={<RouteLoadingFallback fullPage />}><AcceptInvitationPage /></Suspense>} />
      <Route path="/app/invoices/:invoiceId" element={<Suspense fallback={<RouteLoadingFallback fullPage />}><ProtectedRoute><InvoicePrintPage /></ProtectedRoute></Suspense>} />
      <Route
        path="/app/*"
        element={
          <ProtectedRoute>
            <AppShell />
          </ProtectedRoute>
        }
      />
      <Route path="/" element={<HomeRoute />} />
      <Route path="*" element={<HomeRoute />} />
    </Routes>
  );
}


export default App;
