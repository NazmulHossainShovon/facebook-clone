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

export default apiClient;
