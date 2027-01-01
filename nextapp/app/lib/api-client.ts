import axios from 'axios';
import { FLAGPILOT_ORG_HEADER, getSelectedOrgId, shouldSendOrgHeader } from './flagpilotOrg';

const apiClient = axios.create({
  baseURL: process.env.NEXT_PUBLIC_API_URL,
  headers: {
    'Content-Type': 'application/json',
  },
});

apiClient.interceptors.request.use(
  async config => {
    if (typeof window !== 'undefined') {
      if (localStorage.getItem('user-info')) {
        config.headers.Authorization = `Bearer ${localStorage.getItem(
          'user-token'
        )}`;
      }
      const orgId = getSelectedOrgId();
      if (orgId && shouldSendOrgHeader(config.url)) {
        config.headers[FLAGPILOT_ORG_HEADER] = orgId;
      }
    }
    return config;
  },
  error => {
    Promise.reject(error);
  }
);

// A login that ended (logged out on all devices, or expired) goes back to the login page, instead
// of every page failing with errors. Only the server's own "login is not valid" answers count.
const ENDED_LOGIN = /^(Invalid token|This login has ended)/;
apiClient.interceptors.response.use(undefined, error => {
  const message = error?.response?.data?.message;
  if (
    typeof window !== 'undefined' &&
    error?.response?.status === 401 &&
    typeof message === 'string' &&
    ENDED_LOGIN.test(message) &&
    localStorage.getItem('user-token')
  ) {
    localStorage.removeItem('user-info');
    localStorage.removeItem('user-token');
    if (!window.location.pathname.startsWith('/login')) window.location.assign('/login');
  }
  return Promise.reject(error);
});

export default apiClient;
