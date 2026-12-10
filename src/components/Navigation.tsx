import { useEffect, useState } from 'react';
import { ArrowUpRight, BadgePoundSterling, CircleHelp, FilePlus, FlaskConical, Home, LogIn, LogOut, Package, Settings, Tags, Users } from 'lucide-react';


import { useAuth } from '../auth/useAuth';
import { staffJobRoleLabel } from '../auth/jobRole';
import { useApp, type Screen } from '../context/AppContext';
import HhhBrandMark from './HhhBrandMark';
import WorkspaceNavigation, { type WorkspaceFooterLink, type WorkspaceNavGroup } from './WorkspaceNavigation';
import { getPharmacyPortalLinks, openPharmacyPartnerTerms, type PharmacyPortalLinks } from '../shared/api';
import { openInNewTab } from '../auth/openInNewTab';
import { pharmacyWorkspaceStatusLabel } from '../training/workspace';
import { useDemoMode } from './useDemoMode';

export default function Navigation() {
  const { state, dispatch } = useApp();
  const { state: authState, signOutStaff } = useAuth();
  const demo = useDemoMode();
  // Brief 2.4: footer links set by HHH admin. A failed fetch just leaves them out.
  const [portalLinks, setPortalLinks] = useState<PharmacyPortalLinks | null>(null);
  useEffect(() => {
    let live = true;
    getPharmacyPortalLinks().then(result => { if (live) setPortalLinks(result); }).catch(() => undefined);
    return () => { live = false; };
  }, []);
  const organisation = state.organisations.find(org => org.id === state.currentOrganisationId) ?? state.organisations[0];
  const tenantOrders = state.orders.filter(order => order.organisationId === organisation.id);
  const isAdminViewingClient = state.staffSession?.role === 'admin';
  const staffName = state.staffSession?.name || 'Staff User';
  const staffInitials = staffName.split(' ').map(part => part[0]).join('').slice(0, 2).toUpperCase();
  // New enquiries nobody at the pharmacy has opened yet: a pulsing dot on Patients.
  const freshEnquiries = state.enquiries.filter(enquiry => enquiry.organisationId === organisation.id && enquiry.opened === false && !enquiry.closedAt).length;
  const counts: Partial<Record<Screen, number>> = {
    create: tenantOrders.filter(o => o.payment.status === 'none' && o.prescriptions.some(r => r.items.length > 0)).length,
    orders: tenantOrders.filter(o => o.payment.status !== 'none' && o.prescriptions.some(r => r.status !== 'collected')).length,
  };

  const groups: WorkspaceNavGroup<Screen>[] = [
    {
      label: 'Operations',
      items: [
        { key: 'home', label: 'Overview', icon: <Home size={17} /> },
        { key: 'create', label: 'Create Order', shortLabel: 'Create', icon: <FilePlus size={17} />, count: counts.create },
        { key: 'orders', label: 'Orders', shortLabel: 'Orders', icon: <Package size={17} />, count: counts.orders },
        { key: 'patients', label: 'Patients', shortLabel: 'Patients', icon: <Users size={17} />, count: counts.patients, fresh: freshEnquiries },
      ],
    },
    {
      label: 'Workspace',
      items: [
        { key: 'formulary', label: 'Catalogue', shortLabel: 'Catalogue', icon: <Tags size={17} /> },
        { key: 'finance', label: 'Financials', shortLabel: 'Financials', icon: <BadgePoundSterling size={17} /> },
      ],
    },
    {
      label: 'Settings and Support',
      placement: 'bottom',
      items: [
        { key: 'help', label: 'Help', shortLabel: 'Help', icon: <CircleHelp size={17} /> },
        { key: 'settings', label: 'Settings & Support', shortLabel: 'Settings', icon: <Settings size={17} /> },
      ],
    },
  ];


  const footerLinks: WorkspaceFooterLink[] = [
    ...(portalLinks?.privacyNoticeUrl && /^https?:\/\//i.test(portalLinks.privacyNoticeUrl)
      ? [{ label: 'Privacy Notice', href: portalLinks.privacyNoticeUrl }]
      : portalLinks?.privacyNoticePdf
        ? [{ label: 'Privacy Notice', onClick: () => void openInNewTab(() => openPharmacyPartnerTerms('privacy')).catch(() => undefined) }]
        : []),
    ...(portalLinks?.subprocessorsPublished ? [{ label: 'Sub-Processors', onClick: () => dispatch({ type: 'SET_SCREEN', screen: 'subprocessors' }) }] : []),
  ];

  return (
    <WorkspaceNavigation
      ariaLabel="Pharmacy workspace"
      activeKey={state.screen === 'contacts' ? 'settings' : state.screen}
      groups={groups}
      mobilePrimaryKeys={['home', 'create', 'orders', 'patients']}
      onNavigate={screen => dispatch({ type: 'SET_SCREEN', screen })}
      links={footerLinks}
      brand={{ title: 'Holistic Health Hub', subtitle: 'Pharmacy Operations', partner: organisation.name, logo: <HhhBrandMark /> }}
      user={{ initials: staffInitials, name: staffName, role: isAdminViewingClient ? 'HHH administrator' : `${staffJobRoleLabel(authState.staff?.jobRole)} · ${state.demoMode ? 'Demo' : pharmacyWorkspaceStatusLabel(state.workspaceMode)}` }}
      footerAction={demo.available ? {
        label: demo.active ? 'Return to Live' : 'Demo Mode',
        icon: demo.active ? <LogIn size={14} /> : <FlaskConical size={14} />,
        onClick: demo.active ? demo.returnToLive : demo.turnOn,
      } : undefined}
      exitAction={{
        label: isAdminViewingClient ? 'Return to Administration' : 'Sign Out',
        icon: isAdminViewingClient ? <ArrowUpRight size={14} /> : <LogOut size={14} />,
        onClick: () => { if (isAdminViewingClient) dispatch({ type: 'SET_PORTAL_MODE', mode: 'admin' }); else void signOutStaff(); },
      }}
    />
  );
}
