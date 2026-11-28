import { create } from "zustand";
import { apiClient } from "@/api/client";
import { type User, type UserRegisterParams } from "@/types";

// 用户认证状态（httpOnly Cookie，前端读不到 token）
// 与管理员 store/auth.ts 完全隔离，互不影响
interface UserAuthState {
    user: User | null;
    isLoading: boolean;
    error: string | null;
    login: (email: string, password: string) => Promise<void>;
    register: (params: UserRegisterParams) => Promise<void>;
    logout: () => Promise<void>;
    checkAuth: () => Promise<void>;
}

export const useUserAuthStore = create<UserAuthState>((set) => ({
    user: null,
    // 初始为 true：应用启动时要先调 /api/user/me 确认登录态
    isLoading: true,
    error: null,

    login: async (email, password) => {
        set({ isLoading: true, error: null });
        try {
            const response = await apiClient.userLogin(email, password);
            if (!response.data) {
                throw new Error(response.message || "登录失败，请稍后重试");
            }
            // 登录成功后后端已 Set-Cookie，再拉一次 me 获取完整信息（含 quotaUsed）
            const me = await apiClient.userMe();
            set({ user: me.data ?? response.data, isLoading: false });
        } catch (error) {
            set({
                user: null,
                isLoading: false,
                error: error instanceof Error ? error.message : "登录失败，请稍后重试",
            });
            throw error;
        }
    },

    register: async (params) => {
        set({ isLoading: true, error: null });
        try {
            const response = await apiClient.userRegister(params);
            if (!response.data) {
                throw new Error(response.message || "注册失败，请稍后重试");
            }
            // 注册接口不保证种 Cookie，注册成功后显式登录一次
            const loginResponse = await apiClient.userLogin(params.email, params.password);
            const me = await apiClient.userMe();
            set({ user: me.data ?? loginResponse.data ?? response.data, isLoading: false });
        } catch (error) {
            set({
                user: null,
                isLoading: false,
                error: error instanceof Error ? error.message : "注册失败，请稍后重试",
            });
            throw error;
        }
    },

    logout: async () => {
        try {
            await apiClient.userLogout();
        } catch {
            // 登出接口失败也照常清本地状态
        }
        set({ user: null, error: null, isLoading: false });
    },

    checkAuth: async () => {
        set({ isLoading: true });
        try {
            const response = await apiClient.userMe();
            set({ user: response.data ?? null, isLoading: false });
        } catch {
            // 401 = 未登录，是正常状态；网络异常等也按未登录处理，不弹全局报错
            set({ user: null, isLoading: false });
        }
    },
}));