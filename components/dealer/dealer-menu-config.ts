export type DealerMenuItem = {
  id: string;
  number: string;
  title: string;
  iconName: string;
  badgeKey?: string;
  translations?: Record<string, string>;
};

export const DEALER_MENU_ITEMS: DealerMenuItem[] = [
  {
    id: '01-dashboard',
    number: '01',
    title: 'Dashboard',
    iconName: 'LayoutDashboard',
    translations: {
      en: 'Dashboard',
      te: 'డ్యాష్‌బోర్డ్',
      hi: 'डैशबोर्ड',
    },
  },
  {
    id: '02-catalogue',
    number: '02',
    title: 'Product Catalogue',
    iconName: 'PlusCircle',
    translations: {
      en: 'Product Catalogue',
      te: 'ప్రొడక్ట్ కేటలాగ్',
      hi: 'प्रोडक्ट कैटलॉग',
    },
  },
  {
    id: '03-inventory',
    number: '03',
    title: 'My Inventory',
    iconName: 'Boxes',
    badgeKey: 'out_of_stock',
    translations: {
      en: 'My Inventory',
      te: 'నా ఇన్వెంటరీ',
      hi: 'मेरी इन्वेंटरी',
    },
  },
  {
    id: '04-enquiries',
    number: '04',
    title: 'Enquiries',
    iconName: 'MessageSquareText',
    badgeKey: 'pending_enquiries',
    translations: {
      en: 'Enquiries',
      te: 'విచారణలు',
      hi: 'पूछताछ',
    },
  },
  {
    id: '05-leads',
    number: '05',
    title: 'Lead Management',
    iconName: 'HelpCircle',
    translations: {
      en: 'Lead Management',
      te: 'లీడ్ మేనేజ్‌మెంట్',
      hi: 'लीड प्रबंधन',
    },
  },
  {
    id: '06-notifications',
    number: '06',
    title: 'Notifications',
    iconName: 'Bell',
    translations: {
      en: 'Notifications',
      te: 'నోటిఫికేషన్లు',
      hi: 'सूचनाएं',
    },
  },
  {
    id: '07-profile',
    number: '07',
    title: 'Shop Profile',
    iconName: 'Store',
    translations: {
      en: 'Shop Profile',
      te: 'దుకాణం ప్రొఫైల్',
      hi: 'दुकान प्रोफ़ाइल',
    },
  },
  {
    id: '08-settings',
    number: '08',
    title: 'Settings',
    iconName: 'Settings',
    translations: {
      en: 'Settings',
      te: 'సెట్టింగ్‌లు',
      hi: 'सेटिंग्स',
    },
  },
  {
    id: '09-logout',
    number: '09',
    title: 'Logout',
    iconName: 'LogOut',
    translations: {
      en: 'Logout',
      te: 'లాగ్ అవుట్',
      hi: 'लॉग आउट',
    },
  },
];
