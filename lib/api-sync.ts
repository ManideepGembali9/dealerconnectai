'use client';

import type {
  AppSettings,
  Brand,
  Category,
  CustomerProfile,
  Dealer,
  DealerApplication,
  DealerApplicationStatus,
  DealerSupportEnquiry,
  Enquiry,
  ModerationLog,
  Notification,
  Product,
  PushNotification,
  Review,
  ReviewReport,
} from './types';
import type { PlatformSupportSettings, RealtimeTopic } from './server-db';
import { publishRealtimeBroadcast } from './realtime-client';

export type CustomerStatePayload = {
  wishlist: string[];
  cart: Array<{ product: Product; quantity: number; selectedVariant?: string }>;
  compare: string[];
  savedDealers: string[];
  location: { pinCode: string | null; label: string | null; lat: number | null; lng: number | null } | null;
  updatedAt?: string;
};

export type SyncSnapshot = {
  categories: Category[];
  brands: Brand[];
  dealers: Dealer[];
  dealerApplications: DealerApplication[];
  products: Product[];
  enquiries: Enquiry[];
  dealerEnquiries: DealerSupportEnquiry[];
  reviews: Review[];
  reviewReports: ReviewReport[];
  moderationLogs: ModerationLog[];
  notifications: Notification[];
  pushNotifications: PushNotification[];
  platformSettings: PlatformSupportSettings;
  appSettings: AppSettings;
  updatedAt: number;
};

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    credentials: 'include',
    cache: 'no-store',
    ...init,
    headers: {
      'Content-Type': 'application/json',
      ...(init?.headers || {}),
    },
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) {
    throw new Error(data?.error || `Request failed (${res.status})`);
  }
  return data as T;
}

export const apiSync = {
  fetchSnapshot: () => apiJson<SyncSnapshot>('/api/sync'),

  fetchDealers: async (scope?: 'admin'): Promise<Dealer[]> => {
    const q = scope ? `?scope=${scope}` : '';
    const data = await apiJson<{ dealers: Dealer[] }>(`/api/dealers${q}`);
    return data.dealers || [];
  },

  saveDealer: async (dealer: Partial<Dealer>, method: 'POST' | 'PATCH' = 'PATCH'): Promise<Dealer> => {
    const data = await apiJson<{ dealer: Dealer }>('/api/dealers', {
      method,
      body: JSON.stringify(dealer),
    });
    publishRealtimeBroadcast('dealers');
    return data.dealer;
  },

  deleteDealer: async (id: string) => {
    const res = await apiJson<{ deleted: boolean }>(`/api/dealers?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    publishRealtimeBroadcast('dealers');
    return res;
  },

  fetchProducts: async (opts?: {
    dealerId?: string;
    masterOnly?: boolean;
    includeUnapproved?: boolean;
    scope?: 'public' | 'admin' | 'dealer';
  }): Promise<Product[]> => {
    const params = new URLSearchParams();
    if (opts?.dealerId) params.set('dealerId', opts.dealerId);
    if (opts?.masterOnly) params.set('masterOnly', 'true');
    if (opts?.includeUnapproved) params.set('includeUnapproved', 'true');
    if (opts?.scope) params.set('scope', opts.scope);
    const q = params.toString() ? `?${params.toString()}` : '';
    const data = await apiJson<{ products: Product[] }>(`/api/products${q}`);
    return data.products || [];
  },

  saveProduct: async (
    product: Partial<Product> & {
      from_catalogue?: boolean;
      resubmit?: boolean;
      action?: 'approve' | 'reject' | 'request_info' | 'link_master';
      reason?: string;
      syncMasterDetails?: boolean;
    },
    isUpdate = false
  ): Promise<Product> => {
    const data = await apiJson<{ product: Product }>('/api/products', {
      method: isUpdate ? 'PATCH' : 'POST',
      body: JSON.stringify(product),
    });
    publishRealtimeBroadcast('products');
    return data.product;
  },

  bulkUpdateProducts: async (
    bulkUpdates: Array<{
      id: string;
      stock_qty?: number;
      stock_status?: Product['stock_status'];
      low_stock_threshold?: number;
    }>
  ): Promise<Product[]> => {
    const data = await apiJson<{ products: Product[] }>('/api/products', {
      method: 'PATCH',
      body: JSON.stringify({ bulkUpdates }),
    });
    publishRealtimeBroadcast('products');
    return data.products || [];
  },

  deleteProduct: async (id: string) => {
    const res = await apiJson<{ deleted: boolean }>(`/api/products?id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    publishRealtimeBroadcast('products');
    return res;
  },

  fetchDealerEnquiries: async (opts?: { scope?: 'dealer' | 'admin'; dealerId?: string }): Promise<DealerSupportEnquiry[]> => {
    const params = new URLSearchParams();
    if (opts?.scope) params.set('scope', opts.scope);
    if (opts?.dealerId) params.set('dealerId', opts.dealerId);
    const q = params.toString() ? `?${params.toString()}` : '';
    const data = await apiJson<{ dealerEnquiries: DealerSupportEnquiry[] }>(`/api/dealer-enquiries${q}`);
    return data.dealerEnquiries || [];
  },

  createDealerEnquiry: async (payload: {
    subject: string;
    category: DealerSupportEnquiry['category'];
    priority: DealerSupportEnquiry['priority'];
    description: string;
    attachment_url?: string | null;
  }): Promise<DealerSupportEnquiry> => {
    const data = await apiJson<{ dealerEnquiry: DealerSupportEnquiry }>('/api/dealer-enquiries', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    publishRealtimeBroadcast('dealer_enquiries');
    return data.dealerEnquiry;
  },

  updateDealerEnquiry: async (payload: {
    id: string;
    actorRole?: 'dealer' | 'admin';
    message?: string;
    attachment_url?: string | null;
    status?: DealerSupportEnquiry['status'];
    assigned_to?: string;
    internal_notes?: string;
  }): Promise<DealerSupportEnquiry> => {
    const data = await apiJson<{ dealerEnquiry: DealerSupportEnquiry }>('/api/dealer-enquiries', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    publishRealtimeBroadcast('dealer_enquiries');
    return data.dealerEnquiry;
  },

  fetchEnquiries: async (opts?: { scope?: 'customer' | 'dealer' | 'admin'; dealerId?: string; status?: string }): Promise<Enquiry[]> => {
    const params = new URLSearchParams();
    if (opts?.scope) params.set('scope', opts.scope);
    if (opts?.dealerId) params.set('dealerId', opts.dealerId);
    if (opts?.status) params.set('status', opts.status);
    const q = params.toString() ? `?${params.toString()}` : '';
    const data = await apiJson<{ enquiries: Enquiry[] }>(`/api/enquiries${q}`);
    return data.enquiries || [];
  },

  createEnquiry: async (payload: Partial<Enquiry>): Promise<Enquiry> => {
    const data = await apiJson<{ enquiry: Enquiry }>('/api/enquiries', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    publishRealtimeBroadcast('enquiries');
    return data.enquiry;
  },

  updateEnquiry: async (payload: Partial<Enquiry> & { id: string; actorRole?: 'customer' | 'dealer' | 'admin'; follow_up_message?: string }): Promise<Enquiry> => {
    const data = await apiJson<{ enquiry: Enquiry }>('/api/enquiries', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    publishRealtimeBroadcast('enquiries');
    return data.enquiry;
  },

  fetchReviews: async (opts?: { productId?: string; dealerId?: string; scope?: 'customer' | 'dealer' | 'admin' }): Promise<{
    reviews: Review[];
    reports?: ReviewReport[];
    moderationLogs?: ModerationLog[];
    canReview?: boolean;
    alreadyReviewed?: boolean;
  }> => {
    const params = new URLSearchParams();
    if (opts?.productId) params.set('productId', opts.productId);
    if (opts?.dealerId) params.set('dealerId', opts.dealerId);
    if (opts?.scope) params.set('scope', opts.scope);
    const q = params.toString() ? `?${params.toString()}` : '';
    return apiJson(`/api/reviews${q}`);
  },

  createReview: async (payload: {
    dealer_id: string | null;
    product_id: string | null;
    customer_name: string;
    rating: number;
    comment: string;
    quality_rating?: number | null;
  }): Promise<Review> => {
    const data = await apiJson<{ review: Review }>('/api/reviews', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    publishRealtimeBroadcast('reviews');
    return data.review;
  },

  updateReview: async (payload: {
    id: string;
    action: 'edit' | 'report' | 'dealer_reply' | 'delete_dealer_reply' | 'approve' | 'flag' | 'hide' | 'restore';
    rating?: number;
    comment?: string;
    dealer_response?: string;
    reason?: string;
  }): Promise<Review> => {
    const data = await apiJson<{ review: Review }>('/api/reviews', {
      method: 'PATCH',
      body: JSON.stringify(payload),
    });
    publishRealtimeBroadcast('reviews');
    return data.review;
  },

  deleteReview: async (id: string) => {
    const res = await apiJson<{ deleted?: boolean; hidden?: boolean }>(
      `/api/reviews?id=${encodeURIComponent(id)}`,
      {
        method: 'DELETE',
      }
    );
    publishRealtimeBroadcast('reviews');
    return res;
  },

  fetchDealerApplications: async (): Promise<DealerApplication[]> => {
    const data = await apiJson<{ applications: DealerApplication[] }>('/api/dealer-applications');
    return data.applications || [];
  },

  submitDealerApplication: async (app: Partial<DealerApplication> & { dealer_password?: string | null }): Promise<DealerApplication> => {
    const data = await apiJson<{ application: DealerApplication }>('/api/dealer-applications', {
      method: 'POST',
      body: JSON.stringify(app),
    });
    publishRealtimeBroadcast('dealer_applications');
    return data.application;
  },

  reviewDealerApplication: async (
    id: string,
    action: 'approve' | 'reject' | 'under_review',
    reason?: string
  ): Promise<{ application: DealerApplication; dealer?: Dealer }> => {
    const res = await apiJson<{ application: DealerApplication; dealer?: Dealer }>(
      '/api/dealer-applications',
      {
        method: 'PATCH',
        body: JSON.stringify({ id, action, reason }),
      }
    );
    publishRealtimeBroadcast('dealer_applications');
    publishRealtimeBroadcast('dealers');
    return res;
  },

  fetchNotifications: async (scope?: 'customer' | 'dealer' | 'admin'): Promise<Notification[]> => {
    const q = scope ? `?scope=${scope}` : '';
    const data = await apiJson<{ notifications: Notification[] }>(`/api/notifications${q}`);
    return data.notifications || [];
  },

  fetchPushNotifications: async (scope: 'admin_push' | 'broadcasts' = 'admin_push'): Promise<PushNotification[]> => {
    const data = await apiJson<{ pushNotifications: PushNotification[] }>(`/api/notifications?scope=${scope}`);
    return data.pushNotifications || [];
  },

  sendPushNotificationWithDelivery: async (payload: {
    title: string;
    body: string;
    target_audience: PushNotification['target_audience'];
    target_user_ids?: string[] | null;
  }): Promise<{
    pushNotification: PushNotification;
    delivery?: {
      configured: boolean;
      totalTargets: number;
      sentCount: number;
      failedCount: number;
      removedCount: number;
      error?: string;
    };
  }> => {
    const res = await apiJson<{
      pushNotification: PushNotification;
      delivery?: {
        configured: boolean;
        totalTargets: number;
        sentCount: number;
        failedCount: number;
        removedCount: number;
        error?: string;
      };
    }>('/api/notifications', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    publishRealtimeBroadcast('notifications');
    return res;
  },

  sendPushNotification: async (payload: {
    title: string;
    body: string;
    target_audience: PushNotification['target_audience'];
    target_user_ids?: string[] | null;
  }): Promise<PushNotification> => {
    const data = await apiJson<{ pushNotification: PushNotification }>('/api/notifications', {
      method: 'POST',
      body: JSON.stringify(payload),
    });
    publishRealtimeBroadcast('notifications');
    return data.pushNotification;
  },

  markNotificationRead: async (id: string, scope?: 'customer' | 'dealer' | 'admin') => {
    const res = await apiJson('/api/notifications', {
      method: 'PATCH',
      body: JSON.stringify({ id, scope }),
    });
    publishRealtimeBroadcast('notifications');
    return res;
  },

  markAllNotificationsRead: async (scope?: 'customer' | 'dealer' | 'admin') => {
    const res = await apiJson('/api/notifications', {
      method: 'PATCH',
      body: JSON.stringify({ markAll: true, scope }),
    });
    publishRealtimeBroadcast('notifications');
    return res;
  },

  deleteNotification: async (id: string) => {
    const res = await apiJson(`/api/notifications?id=${encodeURIComponent(id)}`, { method: 'DELETE' });
    publishRealtimeBroadcast('notifications');
    return res;
  },

  fetchMetadata: () =>
    apiJson<{
      categories: Category[];
      brands: Brand[];
      platformSettings: PlatformSupportSettings;
      appSettings: AppSettings;
    }>('/api/metadata'),

  saveMetadata: async (
    kind: 'category' | 'brand' | 'platform_settings' | 'app_settings',
    item: unknown
  ) => {
    const res = await apiJson('/api/metadata', {
      method: 'POST',
      body: JSON.stringify({ kind, item }),
    });
    const topicMap: Record<typeof kind, RealtimeTopic> = {
      category: 'categories',
      brand: 'brands',
      platform_settings: 'settings',
      app_settings: 'settings',
    };
    publishRealtimeBroadcast(topicMap[kind]);
    return res;
  },

  deleteMetadata: async (kind: 'category' | 'brand', id: string) => {
    const res = await apiJson(`/api/metadata?kind=${encodeURIComponent(kind)}&id=${encodeURIComponent(id)}`, {
      method: 'DELETE',
    });
    publishRealtimeBroadcast(kind === 'category' ? 'categories' : 'brands');
    return res;
  },

  fetchCurrentCustomer: () =>
    apiJson<{ customer: CustomerProfile | null }>('/api/customers'),

  fetchAdminCustomers: async (): Promise<
    Array<CustomerProfile & { status: 'active' | 'inactive' | 'suspended'; search_count: number; enquiry_count: number }>
  > => {
    const data = await apiJson<{
      customers: Array<
        CustomerProfile & { status: 'active' | 'inactive' | 'suspended'; search_count: number; enquiry_count: number }
      >;
    }>('/api/customers');
    return data.customers || [];
  },

  customerLogin: (email: string, password: string) =>
    apiJson<{ customer: CustomerProfile; customerState?: CustomerStatePayload | null }>('/api/customers', {
      method: 'POST',
      body: JSON.stringify({ action: 'login', email, password }),
    }),

  customerSignup: (payload: {
    email: string;
    password: string;
    full_name: string;
    phone?: string;
    pin_code: string;
  }) =>
    apiJson<{
      customer: CustomerProfile;
      customerState?: CustomerStatePayload | null;
    }>('/api/customers', {
      method: 'POST',
      body: JSON.stringify({ action: 'signup', ...payload }),
    }),

  customerGoogleAuth: () =>
    apiJson<{
      customer: CustomerProfile;
      isNewCustomer?: boolean;
      customerState?: CustomerStatePayload | null;
    }>('/api/customers', {
      method: 'POST',
      body: JSON.stringify({ action: 'google' }),
    }),

  updateCustomerProfileApi: (data: Partial<CustomerProfile> & { new_password?: string }) =>
    apiJson<{ customer: CustomerProfile }>('/api/customers', {
      method: 'POST',
      body: JSON.stringify({ action: 'update', data }),
    }),

  updateAdminCustomerStatus: (id: string, status: 'active' | 'inactive' | 'suspended') =>
    apiJson<{ customer: CustomerProfile }>('/api/customers', {
      method: 'POST',
      body: JSON.stringify({ action: 'status', id, status }),
    }),

  fetchCustomerState: () => apiJson<{ state: CustomerStatePayload }>('/api/customer-state'),

  mutateCustomerState: async (payload: Record<string, unknown>) => {
    const res = await apiJson<{ state: CustomerStatePayload }>('/api/customer-state', {
      method: 'POST',
      keepalive: true,
      body: JSON.stringify(payload),
    });
    publishRealtimeBroadcast('customer_state');
    return res;
  },
};

export type { DealerApplicationStatus };
