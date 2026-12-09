interface PasswordResetResponse {
  success: boolean;
  message: string;
  devResetUrl?: string;
  passwordChangedAt?: string;
}

async function readJson(response: Response): Promise<PasswordResetResponse> {
  const raw = await response.text();
  let data: Record<string, unknown> = {};

  if (raw) {
    try {
      data = JSON.parse(raw);
    } catch {
      // A non-JSON response is treated as a generic failure below.
    }
  }

  return {
    success: data.success === true,
    message: typeof data.message === 'string' ? data.message : '',
    devResetUrl: typeof data.devResetUrl === 'string' ? data.devResetUrl : undefined,
    passwordChangedAt:
      typeof data.passwordChangedAt === 'string' ? data.passwordChangedAt : undefined,
  };
}

export async function requestPasswordReset(email: string): Promise<PasswordResetResponse> {
  try {
    const response = await fetch('/api/forgot-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ email }),
    });
    const data = await readJson(response);

    if (!response.ok) {
      return {
        success: false,
        message: data.message || 'Unable to send the reset link right now. Please try again.',
      };
    }

    return data;
  } catch {
    return {
      success: false,
      message: 'Unable to reach the password reset service. Please check your connection.',
    };
  }
}

export async function confirmPasswordReset(
  token: string,
  password: string
): Promise<PasswordResetResponse> {
  try {
    const response = await fetch('/api/reset-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ token, password }),
    });
    const data = await readJson(response);

    if (!response.ok) {
      return {
        success: false,
        message: data.message || 'Unable to reset your password right now. Please try again.',
      };
    }

    return data;
  } catch {
    return {
      success: false,
      message: 'Unable to reach the password reset service. Please check your connection.',
    };
  }
}

export async function changeAccountPassword(params: {
  email: string;
  customer_uid?: string;
  currentPassword: string;
  newPassword: string;
}): Promise<PasswordResetResponse> {
  try {
    const response = await fetch('/api/change-password', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(params),
    });
    const data = await readJson(response);

    if (!response.ok) {
      return {
        success: false,
        message: data.message || 'Unable to change your password right now. Please try again.',
      };
    }

    return data;
  } catch {
    return {
      success: false,
      message: 'Unable to reach the password service. Please check your connection.',
    };
  }
}
