import * as yup from 'yup';

/**
 * Yup Validation Schemas
 */

// Login validation schema
export const loginValidationSchema = yup.object({
  email: yup
    .string()
    .email('Please enter a valid email address')
    .required('Email is required'),
  password: yup
    .string()
    .min(6, 'Password must be at least 6 characters')
    .max(128, 'Password must be less than 128 characters')
    .required('Password is required'),
});

// Forgot password validation schema
export const forgotPasswordValidationSchema = yup.object({
  email: yup
    .string()
    .email('Please enter a valid email address')
    .required('Email is required'),
});

// Signup validation schema
export const signupValidationSchema = yup.object({
  email: yup
    .string()
    .email('Please enter a valid email address')
    .required('Email is required'),
  password: yup
    .string()
    .min(6, 'Password must be at least 6 characters')
    .max(128, 'Password must be less than 128 characters')
    .required('Password is required'),
  confirmPassword: yup
    .string()
    .oneOf([yup.ref('password'), null], 'Passwords do not match')
    .required('Please confirm your password'),
});

// Name validation schema (for future use)
export const nameValidationSchema = yup.object({
  name: yup
    .string()
    .min(2, 'Name must be at least 2 characters')
    .max(50, 'Name must be less than 50 characters')
    .matches(/^[a-zA-Z\s]+$/, 'Name must contain only letters and spaces')
    .required('Name is required'),
});

// Phone validation schema (for future use)
export const phoneValidationSchema = yup.object({
  phone: yup
    .string()
    .matches(/^[\d\s\-+()]+$/, 'Please enter a valid phone number')
    .test('min-digits', 'Phone number must be at least 10 digits', (value) => {
      if (!value) return false;
      return value.replace(/\D/g, '').length >= 10;
    })
    .required('Phone number is required'),
});

// Contact form validation schema (for future use)
export const contactValidationSchema = yup.object({
  name: yup
    .string()
    .min(2, 'Name must be at least 2 characters')
    .required('Name is required'),
  email: yup
    .string()
    .email('Please enter a valid email address')
    .required('Email is required'),
  message: yup
    .string()
    .min(10, 'Message must be at least 10 characters')
    .max(500, 'Message must be less than 500 characters')
    .required('Message is required'),
});

// Profile update validation schema (for future use)
export const profileValidationSchema = yup.object({
  displayName: yup
    .string()
    .min(2, 'Display name must be at least 2 characters')
    .max(50, 'Display name must be less than 50 characters')
    .required('Display name is required'),
  email: yup
    .string()
    .email('Please enter a valid email address')
    .required('Email is required'),
  phone: yup
    .string()
    .matches(/^[\d\s\-+()]+$/, 'Please enter a valid phone number')
    .test('min-digits', 'Phone number must be at least 10 digits', (value) => {
      if (!value) return true; // Phone is optional
      return value.replace(/\D/g, '').length >= 10;
    })
    .nullable(),
});
