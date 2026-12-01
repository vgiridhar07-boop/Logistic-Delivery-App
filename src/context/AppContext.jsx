import { createContext, useContext, useReducer } from 'react';

const AppContext = createContext();

const initialState = {
  currentPage: 'roleSelection',
  userRole: null,
  user: { name: '', phone: '', email: '', country: '', state: '', district: '' },
  pickup: { address: '', lat: null, lng: null },
  drop: { address: '', lat: null, lng: null },
  weight: 0,
  selectedVehicle: null,
  totalPrice: 0,
  distance: 0,
  assignedDriver: null,
  orderStatus: 'pending',
  driverLocation: { lat: null, lng: null },
  driverProfile: {
    name: '',
    phone: '',
    email: '',
    country: '',
    state: '',
    district: '',
    vehicleNumber: '',
    vehicleType: '',
  },
  availableOrders: [],
  activeOrder: null,
  globalSearchQuery: '',
};

function appReducer(state, action) {
  switch (action.type) {
    case 'SET_PAGE':
      return { ...state, currentPage: action.payload };
    case 'SET_GLOBAL_SEARCH':
      return { ...state, globalSearchQuery: action.payload };
    case 'SET_ROLE':
      return { ...state, userRole: action.payload };
    case 'SET_USER':
      return { ...state, user: { ...state.user, ...action.payload } };
    case 'SET_PICKUP':
      return { ...state, pickup: action.payload };
    case 'SET_DROP':
      return { ...state, drop: action.payload };
    case 'SET_WEIGHT':
      return { ...state, weight: action.payload };
    case 'SET_VEHICLE':
      return { ...state, selectedVehicle: action.payload };
    case 'SET_PRICE':
      return { ...state, totalPrice: action.payload };
    case 'SET_DISTANCE':
      return { ...state, distance: action.payload };
    case 'SET_DRIVER':
      return { ...state, assignedDriver: action.payload };
    case 'SET_ORDER_STATUS':
      return { ...state, orderStatus: action.payload };
    case 'SET_DRIVER_LOCATION':
      return { ...state, driverLocation: action.payload };
    case 'SET_DRIVER_PROFILE':
      return { ...state, driverProfile: { ...state.driverProfile, ...action.payload } };
    case 'SET_AVAILABLE_ORDERS':
      return { ...state, availableOrders: action.payload };
    case 'SET_ACTIVE_ORDER':
      return { ...state, activeOrder: action.payload };
    case 'RESET':
      return { ...initialState };
    default:
      return state;
  }
}

export function AppProvider({ children }) {
  const [state, dispatch] = useReducer(appReducer, initialState);
  return (
    <AppContext.Provider value={{ state, dispatch }}>
      {children}
    </AppContext.Provider>
  );
}

export function useApp() {
  const context = useContext(AppContext);
  if (!context) {
    throw new Error('useApp must be used within AppProvider');
  }
  return context;
}
