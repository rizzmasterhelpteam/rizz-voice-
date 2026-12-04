import type {
  BillingCatalogResponse,
  BillingPlanId,
  BillingProduct,
  UserProfile,
} from '../types';
import { ANDROID_APP_ID } from './policy';
import { apiClient, ApiError } from './client';

interface NativePlayBillingPlugin {
  queryProductDetails(args: { productIds: string[] }): Promise<{
    products: Array<{
      productId: BillingPlanId;
      localizedPrice: string;
      currencyCode: string;
      billingPeriod: 'weekly' | 'monthly';
    }>;
  }>;
  launchBillingFlow(args: { productId: BillingPlanId; obfuscatedAccountId: string }): Promise<{
    state: 'purchased' | 'pending' | 'canceled';
    purchaseToken?: string;
  }>;
  queryPurchases(): Promise<{
    purchases: Array<{ productId: BillingPlanId; purchaseToken: string; state: string }>;
  }>;
}

declare global {
  interface Window {
    Capacitor?: {
      isNativePlatform?: () => boolean;
      Plugins?: {
        PlayBilling?: NativePlayBillingPlugin;
      };
    };
  }
}

export type PurchaseFlowOutcome =
  | { status: 'activated'; user: UserProfile }
  | { status: 'canceled'; message: string }
  | { status: 'pending'; message: string; user: UserProfile }
  | { status: 'error'; message: string };

let purchaseInFlight = false;

export function getGooglePlaySubscriptionsUrl(planId?: BillingPlanId | null): string {
  const base = `https://play.google.com/store/account/subscriptions?package=${encodeURIComponent(ANDROID_APP_ID)}`;
  return planId ? `${base}&sku=${encodeURIComponent(planId)}` : base;
}

export function isNativePlayBillingAvailable(): boolean {
  return Boolean(window.Capacitor?.isNativePlatform?.() && window.Capacitor?.Plugins?.PlayBilling);
}

export async function loadBillingCatalog(): Promise<BillingCatalogResponse> {
  const serverCatalog = await apiClient.getBillingCatalog();

  // On Android Capacitor builds, enrich product pricing from native Google Play Billing
  const plugin = window.Capacitor?.Plugins?.PlayBilling;
  if (plugin && window.Capacitor?.isNativePlatform?.()) {
    try {
      const native = await plugin.queryProductDetails({
        productIds: serverCatalog.products.map((p) => p.productId),
      });
      const merged: BillingProduct[] = serverCatalog.products.map((p) => {
        const hit = native.products.find((np) => np.productId === p.productId);
        if (!hit) return p;
        return {
          ...p,
          localizedPrice: hit.localizedPrice,
          currencyCode: hit.currencyCode,
          priceAvailable: true,
        };
      });
      return {
        ...serverCatalog,
        billingMode: 'google_play',
        products: merged,
        developerPreviewNotice: undefined,
      };
    } catch {
      return {
        ...serverCatalog,
        billingMode: 'store_unavailable',
        products: serverCatalog.products.map((p) => ({
          ...p,
          localizedPrice: null,
          priceAvailable: false,
        })),
      };
    }
  }

  return serverCatalog;
}

export async function executeSubscriptionPurchase(params: {
  planId: BillingPlanId;
  userId: string;
  billingMode: BillingCatalogResponse['billingMode'];
  simulatedState?: 'purchased' | 'pending' | 'canceled';
}): Promise<PurchaseFlowOutcome> {
  if (purchaseInFlight) {
    return { status: 'error', message: 'A purchase is already in progress. Please wait.' };
  }

  purchaseInFlight = true;
  try {
    const plugin = window.Capacitor?.Plugins?.PlayBilling;

    if (plugin && window.Capacitor?.isNativePlatform?.()) {
      const nativeRes = await plugin.launchBillingFlow({
        productId: params.planId,
        obfuscatedAccountId: params.userId,
      });

      if (nativeRes.state === 'canceled') {
        return {
          status: 'canceled',
          message: 'Purchase canceled. A subscription is required to start coaching.',
        };
      }

      const verified = await apiClient.verifyPurchase({
        planId: params.planId,
        purchaseToken: nativeRes.purchaseToken,
        purchaseState: nativeRes.state,
        provider: 'google_play',
      });

      if (verified.unlocked) {
        return { status: 'activated', user: verified.user };
      }
      return {
        status: 'pending',
        message: 'Your Google Play purchase is pending confirmation. Coaching unlocks once payment completes.',
        user: verified.user,
      };
    }

    if (params.billingMode !== 'developer_preview') {
      return {
        status: 'error',
        message: 'Google Play Billing is unavailable on this device. Open Rizz Voice on Android to subscribe.',
      };
    }

    const state = params.simulatedState ?? 'purchased';
    const verified = await apiClient.verifyPurchase({
      planId: params.planId,
      purchaseState: state,
      provider: 'developer_preview',
    });

    if (state === 'canceled') {
      return {
        status: 'canceled',
        message: verified.message || 'Purchase canceled. Subscription is required to start coaching.',
      };
    }

    if (state === 'pending' || !verified.unlocked) {
      return {
        status: 'pending',
        message: 'Purchase is pending payment confirmation. Coaching access stays locked until verified.',
        user: verified.user,
      };
    }

    return { status: 'activated', user: verified.user };
  } catch (err) {
    const msg =
      err instanceof ApiError
        ? err.message
        : 'Verification failed. Your payment was not activated—try restoring purchases or retry.';
    return { status: 'error', message: msg };
  } finally {
    purchaseInFlight = false;
  }
}

export async function restoreAccountPurchases(): Promise<{
  restored: boolean;
  message: string;
  user?: UserProfile;
}> {
  const plugin = window.Capacitor?.Plugins?.PlayBilling;
  let nativeToken: string | undefined;

  if (plugin && window.Capacitor?.isNativePlatform?.()) {
    try {
      const owned = await plugin.queryPurchases();
      nativeToken = owned.purchases[0]?.purchaseToken;
    } catch {
      // Fall back to server-side account association check
    }
  }

  try {
    const res = await apiClient.restorePurchases(nativeToken);
    return { restored: res.restored, message: res.message, user: res.user };
  } catch (err) {
    return {
      restored: false,
      message: err instanceof ApiError ? err.message : 'Unable to restore purchases right now.',
    };
  }
}
