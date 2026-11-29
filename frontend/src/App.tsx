import { useEffect } from "react";
import { BrowserRouter as Router, Routes, Route, Navigate, useLocation } from "react-router-dom";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { AppLayout } from "./components/layout/AppLayout";
import { UserLayout } from "./components/layout/UserLayout";
import { Toaster } from "./components/ui/toaster";
import { useAuthStore } from "./store/auth";
import { useUserAuthStore } from "./store/user-auth";
import { Dashboard } from "./pages/Dashboard";
import { Analytics } from "./pages/Analytics";
import { UsageLogs } from "./pages/UsageLogs";
import { Channels } from "./pages/Channels";
import { Tokens } from "./pages/Tokens";
import { Pricing } from "./pages/Pricing";
import { ApiTest } from "./pages/ApiTest";
import { NotFound } from "./pages/NotFound";
import { SystemSettings } from "./pages/SystemSettings";
import { InviteCodes } from "./pages/InviteCodes";
import { UserLogin } from "./pages/UserLogin";
import { UserRegister } from "./pages/UserRegister";
import { UserTokens } from "./pages/user/UserTokens";
import { UserTokenCreate } from "./pages/user/UserTokenCreate";
import { UserDashboard } from "./pages/user/UserDashboard";
import { UserModelSquare } from "./pages/user/UserModelSquare";
import { UserRedeem } from "./pages/user/UserRedeem";
import { UserAccount } from "./pages/user/UserAccount";
import { UserInvite } from "./pages/user/UserInvite";
import { UserAnnouncements } from "./pages/user/UserAnnouncements";
import { Users as UsersPage } from "./pages/Users";
import { RequestLogs } from "./pages/RequestLogs";
import { Announcements } from "./pages/Announcements";
import { Redemptions } from "./pages/Redemptions";

const queryClient = new QueryClient({
  defaultOptions: {
    queries: {
      retry: 1,
      refetchOnWindowFocus: false,
    },
  },
});

function ProtectedRoute({ children }: { children: React.ReactNode }) {
  const { isAuthenticated, isLoading } = useAuthStore();

  if (isLoading) {
    return null;
  }

  if (!isAuthenticated) {
    return <Navigate to="/" replace />;
  }

  return <>{children}</>;
}

function HomeRoute() {
  const { isAuthenticated, isLoading } = useAuthStore();

  if (isLoading) {
    return null;
  }

  if (isAuthenticated) {
    return <Navigate to="/dashboard" replace />;
  }

  return <Dashboard />;
}

// 用户路由守卫：登录态由 /api/user/me 决定（Cookie 认证，前端读不到 token）
function UserProtectedRoute({ children }: { children: React.ReactNode }) {
  const { user, isLoading } = useUserAuthStore();

  if (isLoading) {
    return null;
  }

  if (!user) {
    return <Navigate to="/user/login" replace />;
  }

  return <>{children}</>;
}

// 按路径前缀切换布局：/user 与 /user/* 用轻量用户壳，其余保持管理员 AppLayout 原样
//
// 注意不能用 pathname.startsWith("/user")：
// 管理员的「用户」页是 /users，它也以 "/user" 开头，
// 会被误判成用户端页面，导致管理员看到用户面板（且侧边栏整块换成用户菜单）。
// 正确判据是「等于 /user」或「以 /user/ 开头」。
function LayoutSwitch({ children }: { children: React.ReactNode }) {
  const location = useLocation();
  const path = location.pathname;

  if (path === "/user" || path.startsWith("/user/")) {
    return <UserLayout>{children}</UserLayout>;
  }

  return <AppLayout>{children}</AppLayout>;
}

function App() {
  const { checkAuth } = useAuthStore();
  const { checkAuth: checkUserAuth } = useUserAuthStore();

  useEffect(() => {
    checkAuth();
    // 用户登录态独立确认（Cookie），与管理员互不影响
    checkUserAuth();
  }, [checkAuth, checkUserAuth]);

  return (
    <QueryClientProvider client={queryClient}>
      <Router>
        <LayoutSwitch>
          <Routes>
            <Route path="/" element={<HomeRoute />} />
            <Route path="/analytics" element={<Navigate to="/dashboard" replace />} />
            <Route
              path="/api-test"
              element={
                <ProtectedRoute>
                  <ApiTest />
                </ProtectedRoute>
              }
            />
            <Route
              path="/dashboard"
              element={
                <ProtectedRoute>
                  <Analytics />
                </ProtectedRoute>
              }
            />
            <Route
              path="/usage-logs"
              element={
                <ProtectedRoute>
                  <UsageLogs />
                </ProtectedRoute>
              }
            />
            <Route
              path="/channels"
              element={
                <ProtectedRoute>
                  <Channels />
                </ProtectedRoute>
              }
            />
            <Route
              path="/channels/new"
              element={
                <ProtectedRoute>
                  <Channels createMode />
                </ProtectedRoute>
              }
            />
            <Route
              path="/channels/edit/:key"
              element={
                <ProtectedRoute>
                  <Channels editRoute />
                </ProtectedRoute>
              }
            />
            <Route
              path="/tokens"
              element={
                <ProtectedRoute>
                  <Tokens />
                </ProtectedRoute>
              }
            />
            <Route
              path="/tokens/new"
              element={
                <ProtectedRoute>
                  <Tokens createMode />
                </ProtectedRoute>
              }
            />
            <Route
              path="/tokens/edit/:key"
              element={
                <ProtectedRoute>
                  <Tokens editRoute />
                </ProtectedRoute>
              }
            />
            <Route
              path="/pricing"
              element={
                <ProtectedRoute>
                  <Pricing />
                </ProtectedRoute>
              }
            />
            <Route
              path="/invites"
              element={
                <ProtectedRoute>
                  <InviteCodes />
                </ProtectedRoute>
              }
            />
            <Route path="/users" element={<ProtectedRoute><UsersPage /></ProtectedRoute>} />
              <Route path="/logs" element={<ProtectedRoute><RequestLogs /></ProtectedRoute>} />
              <Route path="/announcements" element={<ProtectedRoute><Announcements /></ProtectedRoute>} />
              <Route path="/redemptions" element={<ProtectedRoute><Redemptions /></ProtectedRoute>} />
            <Route
              path="/settings"
              element={
                <ProtectedRoute>
                  <SystemSettings />
                </ProtectedRoute>
              }
            />
            {/* ===== 用户侧路由（Cookie 认证，与管理员路由并列）===== */}
            <Route path="/user/login" element={<UserLogin />} />
            <Route path="/user/register" element={<UserRegister />} />
            <Route path="/user" element={<Navigate to="/user/dashboard" replace />} />
            <Route
              path="/user/dashboard"
              element={
                <UserProtectedRoute>
                  <UserDashboard />
                </UserProtectedRoute>
              }
            />
            <Route
              path="/user/tokens"
              element={
                <UserProtectedRoute>
                  <UserTokens />
                </UserProtectedRoute>
              }
            />
            <Route
              path="/user/tokens/new"
              element={
                <UserProtectedRoute>
                  <UserTokenCreate />
                </UserProtectedRoute>
              }
            />
            <Route
              path="/user/models"
              element={
                <UserProtectedRoute>
                  <UserModelSquare />
                </UserProtectedRoute>
              }
            />
            <Route
              path="/user/redeem"
              element={
                <UserProtectedRoute>
                  <UserRedeem />
                </UserProtectedRoute>
              }
            />
            <Route
              path="/user/invite"
              element={
                <UserProtectedRoute>
                  <UserInvite />
                </UserProtectedRoute>
              }
            />
            <Route
              path="/user/announcements"
              element={
                <UserProtectedRoute>
                  <UserAnnouncements />
                </UserProtectedRoute>
              }
            />
            <Route
              path="/user/account"
              element={
                <UserProtectedRoute>
                  <UserAccount />
                </UserProtectedRoute>
              }
            />
            <Route path="*" element={<NotFound />} />
          </Routes>
        </LayoutSwitch>
        <Toaster />
      </Router>
    </QueryClientProvider>
  );
}

export default App;