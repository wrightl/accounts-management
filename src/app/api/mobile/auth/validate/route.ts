import { NextResponse } from 'next/server';
import { getCurrentUser } from '@/lib/auth';
import {
    countCompanyMembers,
    getEntitlements,
} from '@/lib/billing/entitlements';
import { ensureCompanyBilling } from '@/lib/billing/company-billing';
import { getMenuFeatures } from '@/lib/menu/queries';
import { aiGatewayConfigured } from '@/lib/ai/models';
import { visibleMenuFeatures } from '@/lib/mobile/menu';
import { permissionsFor } from '@/lib/roles';
import { ensureLocalUser } from '@/lib/users';

export async function POST() {
    try {
        const user = await getCurrentUser({ support: false });

        if (!user) {
            return NextResponse.json(
                { success: false, error: 'Unauthorized' },
                { status: 401 },
            );
        }

        if (!user.companyId) {
            return NextResponse.json(
                {
                    success: false,
                    error: 'No company associated with this user',
                    code: 'no_company',
                },
                { status: 403 },
            );
        }

        let billing = null;
        try {
            await ensureCompanyBilling(user.companyId);
            const entitlements = await getEntitlements(user.companyId);
            const userCount = await countCompanyMembers(user.companyId);
            billing = {
                plan: entitlements.plan,
                status: entitlements.status,
                readOnly: entitlements.readOnly,
                trialEndsAt: entitlements.trialEndsAt?.toISOString() ?? null,
                maxUsers: entitlements.maxUsers,
                userCount,
                vatExport: entitlements.vatExport,
                complimentary: entitlements.complimentary,
                reason: entitlements.reason,
            };
        } catch (err) {
            console.warn(
                JSON.stringify({
                    level: 'warn',
                    msg: 'mobile_billing_payload_failed',
                    error: err instanceof Error ? err.message : String(err),
                }),
            );
        }

        const localUserId = user.localUserId ?? (await ensureLocalUser(user));
        const enabledFeatures = await getMenuFeatures(localUserId, user.companyId);

        return NextResponse.json({
            success: true,
            user: {
                id: localUserId,
                clerkUserId: user.userId,
                email: user.email ?? '',
                name: user.name ?? '',
                role: user.role,
                companyId: user.companyId,
                entityType: user.entityType,
                permissions: permissionsFor(user.role),
                // Optional pages this person shows in their web menu.
                menuFeatures: visibleMenuFeatures(
                    user.role,
                    user.entityType,
                    enabledFeatures,
                    aiGatewayConfigured(),
                ),
                billing,
            },
        });
    } catch (error) {
        console.error('Auth validation error:', error);
        return NextResponse.json(
            { success: false, error: 'Internal server error' },
            { status: 500 },
        );
    }
}
