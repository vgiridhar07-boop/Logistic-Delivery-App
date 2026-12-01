/**
 * Comprehensive India Geographic Master Registry
 * Covers all 28 States and 8 Union Territories with official districts,
 * administrative headquarters, coordinates, seed towns, localities, and PIN codes.
 */

export const STATES_AND_UTS = [
  // 28 STATES
  { id: 1, name: 'Andhra Pradesh', code: 'AP', type: 'state', capital: 'Amaravati', lat: 15.9129, lng: 79.7400 },
  { id: 2, name: 'Arunachal Pradesh', code: 'AR', type: 'state', capital: 'Itanagar', lat: 28.2180, lng: 94.7278 },
  { id: 3, name: 'Assam', code: 'AS', type: 'state', capital: 'Dispur', lat: 26.2006, lng: 92.9376 },
  { id: 4, name: 'Bihar', code: 'BR', type: 'state', capital: 'Patna', lat: 25.0961, lng: 85.3131 },
  { id: 5, name: 'Chhattisgarh', code: 'CG', type: 'state', capital: 'Raipur', lat: 21.2787, lng: 81.8661 },
  { id: 6, name: 'Goa', code: 'GA', type: 'state', capital: 'Panaji', lat: 15.2993, lng: 74.1240 },
  { id: 7, name: 'Gujarat', code: 'GJ', type: 'state', capital: 'Gandhinagar', lat: 22.2587, lng: 71.1924 },
  { id: 8, name: 'Haryana', code: 'HR', type: 'state', capital: 'Chandigarh', lat: 29.0588, lng: 76.0856 },
  { id: 9, name: 'Himachal Pradesh', code: 'HP', type: 'state', capital: 'Shimla', lat: 31.1048, lng: 77.1734 },
  { id: 10, name: 'Jharkhand', code: 'JH', type: 'state', capital: 'Ranchi', lat: 23.6102, lng: 85.2799 },
  { id: 11, name: 'Karnataka', code: 'KA', type: 'state', capital: 'Bengaluru', lat: 15.3173, lng: 75.7139 },
  { id: 12, name: 'Kerala', code: 'KL', type: 'state', capital: 'Thiruvananthapuram', lat: 10.8505, lng: 76.2711 },
  { id: 13, name: 'Madhya Pradesh', code: 'MP', type: 'state', capital: 'Bhopal', lat: 22.9734, lng: 78.6569 },
  { id: 14, name: 'Maharashtra', code: 'MH', type: 'state', capital: 'Mumbai', lat: 19.7515, lng: 75.7139 },
  { id: 15, name: 'Manipur', code: 'MN', type: 'state', capital: 'Imphal', lat: 24.6637, lng: 93.9063 },
  { id: 16, name: 'Meghalaya', code: 'ML', type: 'state', capital: 'Shillong', lat: 25.4670, lng: 91.3662 },
  { id: 17, name: 'Mizoram', code: 'MZ', type: 'state', capital: 'Aizawl', lat: 23.1645, lng: 92.9376 },
  { id: 18, name: 'Nagaland', code: 'NL', type: 'state', capital: 'Kohima', lat: 26.1584, lng: 94.5624 },
  { id: 19, name: 'Odisha', code: 'OD', type: 'state', capital: 'Bhubaneswar', lat: 20.9517, lng: 85.0985 },
  { id: 20, name: 'Punjab', code: 'PB', type: 'state', capital: 'Chandigarh', lat: 31.1471, lng: 75.3412 },
  { id: 21, name: 'Rajasthan', code: 'RJ', type: 'state', capital: 'Jaipur', lat: 27.0238, lng: 74.2179 },
  { id: 22, name: 'Sikkim', code: 'SK', type: 'state', capital: 'Gangtok', lat: 27.5330, lng: 88.5122 },
  { id: 23, name: 'Tamil Nadu', code: 'TN', type: 'state', capital: 'Chennai', lat: 11.1271, lng: 78.6569 },
  { id: 24, name: 'Telangana', code: 'TS', type: 'state', capital: 'Hyderabad', lat: 18.1124, lng: 79.0193 },
  { id: 25, name: 'Tripura', code: 'TR', type: 'state', capital: 'Agartala', lat: 23.9408, lng: 91.9882 },
  { id: 26, name: 'Uttar Pradesh', code: 'UP', type: 'state', capital: 'Lucknow', lat: 26.8467, lng: 80.9462 },
  { id: 27, name: 'Uttarakhand', code: 'UK', type: 'state', capital: 'Dehradun', lat: 30.0668, lng: 79.0193 },
  { id: 28, name: 'West Bengal', code: 'WB', type: 'state', capital: 'Kolkata', lat: 22.9868, lng: 87.8550 },

  // 8 UNION TERRITORIES
  { id: 29, name: 'Andaman and Nicobar Islands', code: 'AN', type: 'ut', capital: 'Port Blair', lat: 11.7401, lng: 92.6586 },
  { id: 30, name: 'Chandigarh', code: 'CH', type: 'ut', capital: 'Chandigarh', lat: 30.7333, lng: 76.7794 },
  { id: 31, name: 'Dadra and Nagar Haveli and Daman and Diu', code: 'DH', type: 'ut', capital: 'Daman', lat: 20.4283, lng: 72.8397 },
  { id: 32, name: 'Delhi', code: 'DL', type: 'ut', capital: 'New Delhi', lat: 28.7041, lng: 77.1025 },
  { id: 33, name: 'Jammu and Kashmir', code: 'JK', type: 'ut', capital: 'Srinagar', lat: 33.7782, lng: 76.5762 },
  { id: 34, name: 'Ladakh', code: 'LA', type: 'ut', capital: 'Leh', lat: 34.1526, lng: 77.5771 },
  { id: 35, name: 'Lakshadweep', code: 'LD', type: 'ut', capital: 'Kavaratti', lat: 10.5667, lng: 72.6417 },
  { id: 36, name: 'Puducherry', code: 'PY', type: 'ut', capital: 'Puducherry', lat: 11.9416, lng: 79.8083 },
];

/**
 * All official districts for each State and Union Territory (780+ districts total).
 */
export const DISTRICTS_BY_STATE = {
  'Andhra Pradesh': [
    'Alluri Sitharama Raju', 'Anakapalli', 'Ananthapuramu', 'Annamayya', 'Bapatla',
    'Chittoor', 'Dr. B.R. Ambedkar Konaseema', 'East Godavari', 'Eluru', 'Guntur',
    'Kakinada', 'Krishna', 'Kurnool', 'Nandyal', 'NTR', 'Palnadu',
    'Parvathipuram Manyam', 'Prakasam', 'Srikakulam', 'Sri Potti Sriramulu Nellore',
    'Sri Sathya Sai', 'Tirupati', 'Visakhapatnam', 'Vizianagaram', 'West Godavari', 'YSR Kadapa'
  ],
  'Arunachal Pradesh': [
    'Anjaw', 'Changlang', 'Dibang Valley', 'East Kameng', 'East Siang', 'Kamle',
    'Kra Daadi', 'Kurung Kumey', 'Lepa Rada', 'Lohit', 'Longding', 'Lower Dibang Valley',
    'Lower Siang', 'Lower Subansiri', 'Namsai', 'Pakke Kessang', 'Papum Pare', 'Shi Yomi',
    'Siang', 'Tawang', 'Tirap', 'Upper Dibang Valley', 'Upper Siang', 'Upper Subansiri',
    'West Kameng', 'West Siang'
  ],
  'Assam': [
    'Baksa', 'Barpeta', 'Biswanath', 'Bongaigaon', 'Cachar', 'Charaideo', 'Chirang',
    'Darrang', 'Dhemaji', 'Dhubri', 'Dibrugarh', 'Dima Hasao', 'Goalpara', 'Golaghat',
    'Hailakandi', 'Hojai', 'Jorhat', 'Kamrup', 'Kamrup Metropolitan', 'Karbi Anglong',
    'Karimganj', 'Kokrajhar', 'Lakhimpur', 'Majuli', 'Morigaon', 'Nagaon', 'Nalbari',
    'Sivasagar', 'Sonitpur', 'South Salmara-Mankachar', 'Tamulpur', 'Tinsukia', 'Udalguri',
    'West Karbi Anglong', 'Bajali'
  ],
  'Bihar': [
    'Araria', 'Arwal', 'Aurangabad', 'Banka', 'Begusarai', 'Bhagalpur', 'Bhojpur',
    'Buxar', 'Darbhanga', 'East Champaran', 'Gaya', 'Gopalganj', 'Jamui', 'Jehanabad',
    'Kaimur', 'Katihar', 'Khagaria', 'Kishanganj', 'Lakhisarai', 'Madhepura', 'Madhubani',
    'Munger', 'Muzaffarpur', 'Nalanda', 'Nawada', 'Patna', 'Purnia', 'Rohtas',
    'Saharsa', 'Samastipur', 'Saran', 'Sheikhpura', 'Sheohar', 'Sitamarhi', 'Siwan',
    'Supaul', 'Vaishali', 'West Champaran'
  ],
  'Chhattisgarh': [
    'Balod', 'Baloda Bazar-Bhatapara', 'Balrampur-Ramanujganj', 'Bastar', 'Bemetara',
    'Bijapur', 'Bilaspur', 'Dantewada', 'Dhamtari', 'Durg', 'Gariaband',
    'Gaurela-Pendra-Marwahi', 'Janjgir-Champa', 'Jashpur', 'Kabirdham', 'Kanker',
    'Khairagarh-Chhuikhadan-Gandai', 'Kondagaon', 'Korba', 'Koriya', 'Mahasamund',
    'Manendragarh-Chirmiri-Bharatpur', 'Mohla-Manpur-Ambagarh Chowki', 'Mungeli',
    'Narayanpur', 'Raigarh', 'Raipur', 'Rajnandgaon', 'Sarangarh-Bilaigarh', 'Sakti',
    'Sukma', 'Surajpur', 'Surguja'
  ],
  'Goa': [
    'North Goa', 'South Goa'
  ],
  'Gujarat': [
    'Ahmedabad', 'Amreli', 'Anand', 'Aravalli', 'Banaskantha', 'Bharuch', 'Bhavnagar',
    'Botad', 'Chhota Udaipur', 'Dahod', 'Dang', 'Devbhumi Dwarka', 'Gandhinagar',
    'Gir Somnath', 'Jamnagar', 'Junagadh', 'Kheda', 'Kutch', 'Mahisagar', 'Mehsana',
    'Morbi', 'Narmada', 'Navsari', 'Panchmahal', 'Patan', 'Porbandar', 'Rajkot',
    'Sabarkantha', 'Surat', 'Surendranagar', 'Tapi', 'Vadodara', 'Valsad'
  ],
  'Haryana': [
    'Ambala', 'Bhiwani', 'Charkhi Dadri', 'Faridabad', 'Fatehabad', 'Gurugram',
    'Hisar', 'Jhajjar', 'Jind', 'Kaithal', 'Karnal', 'Kurukshetra', 'Mahendragarh',
    'Nuh', 'Palwal', 'Panchkula', 'Panipat', 'Rewari', 'Rohtak', 'Sirsa', 'Sonipat', 'Yamunanagar'
  ],
  'Himachal Pradesh': [
    'Bilaspur', 'Chamba', 'Hamirpur', 'Kangra', 'Kinnaur', 'Kullu', 'Lahaul and Spiti',
    'Mandi', 'Shimla', 'Sirmaur', 'Solan', 'Una'
  ],
  'Jharkhand': [
    'Bokaro', 'Chatra', 'Deoghar', 'Dhanbad', 'Dumka', 'East Singhbhum', 'Garhwa',
    'Giridih', 'Godda', 'Gumla', 'Hazaribagh', 'Jamtara', 'Khunti', 'Koderma',
    'Latehar', 'Lohardaga', 'Pakur', 'Palamu', 'Ramgarh', 'Ranchi', 'Sahibganj',
    'Seraikela Kharsawan', 'Simdega', 'West Singhbhum'
  ],
  'Karnataka': [
    'Bagalkote', 'Ballari', 'Belagavi', 'Bengaluru Rural', 'Bengaluru Urban', 'Bidar',
    'Chamarajanagara', 'Chikkaballapura', 'Chikkamagaluru', 'Chitradurga', 'Dakshina Kannada',
    'Davanagere', 'Dharwad', 'Gadag', 'Hassan', 'Haveri', 'Kalaburagi', 'Kodagu',
    'Kolar', 'Koppal', 'Mandya', 'Mysuru', 'Raichur', 'Ramanagara', 'Shivamogga',
    'Tumakuru', 'Udupi', 'Uttara Kannada', 'Vijayanagara', 'Vijayapura', 'Yadgir'
  ],
  'Kerala': [
    'Alappuzha', 'Ernakulam', 'Idukki', 'Kannur', 'Kasaragod', 'Kollam', 'Kottayam',
    'Kozhikode', 'Malappuram', 'Palakkad', 'Pathanamthitta', 'Thiruvananthapuram', 'Thrissur', 'Wayanad'
  ],
  'Madhya Pradesh': [
    'Agar Malwa', 'Alirajpur', 'Anuppur', 'Ashoknagar', 'Balaghat', 'Barwani', 'Betul',
    'Bhind', 'Bhopal', 'Burhanpur', 'Chhatarpur', 'Chhindwara', 'Damoh', 'Datia',
    'Dewas', 'Dhar', 'Dindori', 'Guna', 'Gwalior', 'Harda', 'Hoshangabad (Narmadapuram)',
    'Indore', 'Jabalpur', 'Jhabua', 'Katni', 'Khandwa', 'Khargone', 'Maihar', 'Mandla',
    'Mandsaur', 'Mauganj', 'Morena', 'Narsinghpur', 'Neemuch', 'Niwari', 'Pandhurna',
    'Panna', 'Raisen', 'Rajgarh', 'Ratlam', 'Rewa', 'Sagar', 'Satna', 'Sehore',
    'Seoni', 'Shahdol', 'Shajapur', 'Sheopur', 'Shivpuri', 'Sidhi', 'Singrauli',
    'Tikamgarh', 'Ujjain', 'Umaria', 'Vidisha'
  ],
  'Maharashtra': [
    'Ahmednagar (Ahilyanagar)', 'Akola', 'Amravati', 'Chhatrapati Sambhajinagar (Aurangabad)',
    'Beed', 'Bhandara', 'Buldhana', 'Chandrapur', 'Dhule', 'Gadchiroli', 'Gondia',
    'Hingoli', 'Jalgaon', 'Jalna', 'Kolhapur', 'Latur', 'Mumbai City', 'Mumbai Suburban',
    'Nagpur', 'Nanded', 'Nandurbar', 'Nashik', 'Osmanabad (Dharashiv)', 'Palghar',
    'Parbhani', 'Pune', 'Raigad', 'Ratnagiri', 'Sangli', 'Satara', 'Sindhudurg',
    'Solapur', 'Thane', 'Wardha', 'Washim', 'Yavatmal'
  ],
  'Manipur': [
    'Bishnupur', 'Chandel', 'Churachandpur', 'Imphal East', 'Imphal West', 'Jiribam',
    'Kakching', 'Kamjong', 'Kangpokpi', 'Noney', 'Pherzawl', 'Senapati', 'Tamenglong',
    'Tengnoupal', 'Thoubal', 'Ukhrul'
  ],
  'Meghalaya': [
    'East Garo Hills', 'East Jaintia Hills', 'East Khasi Hills', 'Eastern West Khasi Hills',
    'North Garo Hills', 'Ri Bhoi', 'South Garo Hills', 'South West Garo Hills',
    'South West Khasi Hills', 'West Garo Hills', 'West Jaintia Hills', 'West Khasi Hills'
  ],
  'Mizoram': [
    'Aizawl', 'Champhai', 'Hnahthial', 'Khawzawl', 'Kolasib', 'Lawngtlai',
    'Lunglei', 'Mamit', 'Saitual', 'Serchhip', 'Siaha'
  ],
  'Nagaland': [
    'Chümoukedima', 'Dimapur', 'Kiphire', 'Kohima', 'Longleng', 'Mokokchung',
    'Mon', 'Niuland', 'Noklak', 'Peren', 'Phek', 'Shamator', 'Tseminyü', 'Tuensang',
    'Wokha', 'Zünheboto'
  ],
  'Odisha': [
    'Angul', 'Balangir', 'Balasore', 'Bargarh', 'Bhadrak', 'Boudh', 'Cuttack',
    'Deogarh', 'Dhenkanal', 'Gajapati', 'Ganjam', 'Jagatsinghpur', 'Jajpur',
    'Jharsuguda', 'Kalahandi', 'Kandhamal', 'Kendrapara', 'Kendujhar', 'Khordha',
    'Koraput', 'Malkangiri', 'Mayurbhanj', 'Nabarangpur', 'Nayagarh', 'Nuapada',
    'Puri', 'Rayagada', 'Sambalpur', 'Subarnapur', 'Sundargarh'
  ],
  'Punjab': [
    'Amritsar', 'Barnala', 'Bathinda', 'Faridkot', 'Fatehgarh Sahib', 'Fazilka',
    'Ferozepur', 'Gurdaspur', 'Hoshiarpur', 'Jalandhar', 'Kapurthala', 'Ludhiana',
    'Malerkotla', 'Mansa', 'Moga', 'Muktsar', 'Pathankot', 'Patiala', 'Rupnagar',
    'Sahibzada Ajit Singh Nagar (Mohali)', 'Sangrur', 'Shahid Bhagat Singh Nagar', 'Tarn Taran'
  ],
  'Rajasthan': [
    'Ajmer', 'Alwar', 'Anupgarh', 'Balotra', 'Banswara', 'Baran', 'Barmer', 'Beawar',
    'Bharatpur', 'Bhilwara', 'Bikaner', 'Bundi', 'Chittorgarh', 'Churu', 'Dausa',
    'Deeg', 'Dholpur', 'Didwana-Kuchaman', 'Dudu', 'Dungarpur', 'Ganganagar',
    'Gangapur City', 'Hanumangarh', 'Jaipur', 'Jaipur Rural', 'Jaisalmer', 'Jalore',
    'Jhalawar', 'Jhunjhunu', 'Jodhpur', 'Jodhpur Rural', 'Karauli', 'Kekri',
    'Khairthal-Tijara', 'Kota', 'Kotputli-Behror', 'Nagaur', 'Neem Ka Thana', 'Pali',
    'Phalodi', 'Pratapgarh', 'Rajsamand', 'Salumbar', 'Sanchore', 'Sawai Madhopur',
    'Shahpura', 'Sikar', 'Sirohi', 'Tonk', 'Udaipur'
  ],
  'Sikkim': [
    'Gangtok', 'Gyalshing', 'Mangan', 'Namchi', 'Pakyong', 'Soreng'
  ],
  'Tamil Nadu': [
    'Ariyalur', 'Chengalpattu', 'Chennai', 'Coimbatore', 'Cuddalore', 'Dharmapuri',
    'Dindigul', 'Erode', 'Kallakurichi', 'Kancheepuram', 'Karur', 'Krishnagiri',
    'Madurai', 'Mayiladuthurai', 'Nagapattinam', 'Kanyakumari', 'Namakkal',
    'Perambalur', 'Pudukkottai', 'Ramanathapuram', 'Ranipet', 'Salem', 'Sivaganga',
    'Tenkasi', 'Thanjavur', 'Theni', 'Thoothukudi', 'Tiruchirappalli', 'Tirunelveli',
    'Tirupathur', 'Tiruppur', 'Tiruvallur', 'Tiruvannamalai', 'Tiruvarur', 'Vellore',
    'Viluppuram', 'Virudhunagar'
  ],
  'Telangana': [
    'Adilabad', 'Bhadradri Kothagudem', 'Hanamkonda', 'Hyderabad', 'Jagtial',
    'Jangaon', 'Jayashankar Bhupalpally', 'Jogulamba Gadwal', 'Kamareddy', 'Karimnagar',
    'Khammam', 'Kumuram Bheem Asifabad', 'Mahabubabad', 'Mahabubnagar', 'Mancherial',
    'Medak', 'Medchal-Malkajgiri', 'Mulugu', 'Nagarkurnool', 'Nalgonda', 'Narayanpet',
    'Nirmal', 'Nizamabad', 'Peddapalli', 'Rajanna Sircilla', 'Ranga Reddy', 'Sangareddy',
    'Siddipet', 'Suryapet', 'Vikarabad', 'Wanaparthy', 'Warangal', 'Yadadri Bhuvanagiri'
  ],
  'Tripura': [
    'Dhalai', 'Gomati', 'Khowai', 'North Tripura', 'Sepahijala', 'South Tripura', 'Unakoti', 'West Tripura'
  ],
  'Uttar Pradesh': [
    'Agra', 'Aligarh', 'Ambedkar Nagar', 'Amethi', 'Amroha', 'Auraiya', 'Ayodhya',
    'Azamgarh', 'Baghpat', 'Bahraich', 'Ballia', 'Balrampur', 'Banda', 'Barabanki',
    'Bareilly', 'Basti', 'Bhadohi', 'Bijnor', 'Budaun', 'Bulandshahr', 'Chandauli',
    'Chitrakoot', 'Deoria', 'Etah', 'Etawah', 'Farrukhabad', 'Fatehpur', 'Firozabad',
    'Gautam Buddha Nagar (Noida)', 'Ghaziabad', 'Ghazipur', 'Gonda', 'Gorakhpur',
    'Hamirpur', 'Hapur', 'Hardoi', 'Hathras', 'Jalaun', 'Jaunpur', 'Jhansi', 'Kannauj',
    'Kanpur Dehat', 'Kanpur Nagar', 'Kasganj', 'Kaushambi', 'Kheri', 'Kushinagar',
    'Lalitpur', 'Lucknow', 'Maharajganj', 'Mahoba', 'Mainpuri', 'Mathura', 'Mau',
    'Meerut', 'Mirzapur', 'Moradabad', 'Muzaffarnagar', 'Pilibhit', 'Pratapgarh',
    'Prayagraj', 'Raebareli', 'Rampur', 'Saharanpur', 'Sambhal', 'Sant Kabir Nagar',
    'Shahjahanpur', 'Shamli', 'Shravasti', 'Siddharthnagar', 'Sitapur', 'Sonbhadra',
    'Sultanpur', 'Unnao', 'Varanasi'
  ],
  'Uttarakhand': [
    'Almora', 'Bageshwar', 'Chamoli', 'Champawat', 'Dehradun', 'Haridwar', 'Nainital',
    'Pauri Garhwal', 'Pithoragarh', 'Rudraprayag', 'Tehri Garhwal', 'Udham Singh Nagar', 'Uttarkashi'
  ],
  'West Bengal': [
    'Alipurduar', 'Bankura', 'Birbhum', 'Cooch Behar', 'Dakshin Dinajpur', 'Darjeeling',
    'Hooghly', 'Howrah', 'Jalpaiguri', 'Jhargram', 'Kalimpong', 'Kolkata', 'Malda',
    'Murshidabad', 'Nadia', 'North 24 Parganas', 'Paschim Bardhaman', 'Paschim Medinipur',
    'Purba Bardhaman', 'Purba Medinipur', 'Purulia', 'South 24 Parganas', 'Uttar Dinajpur'
  ],

  // 8 UNION TERRITORIES
  'Andaman and Nicobar Islands': [
    'Nicobar', 'North and Middle Andaman', 'South Andaman'
  ],
  'Chandigarh': [
    'Chandigarh'
  ],
  'Dadra and Nagar Haveli and Daman and Diu': [
    'Dadra and Nagar Haveli', 'Daman', 'Diu'
  ],
  'Delhi': [
    'Central Delhi', 'East Delhi', 'New Delhi', 'North Delhi', 'North East Delhi',
    'North West Delhi', 'Shahdara', 'South Delhi', 'South East Delhi', 'South West Delhi', 'West Delhi'
  ],
  'Jammu and Kashmir': [
    'Anantnag', 'Bandipora', 'Baramulla', 'Budgam', 'Doda', 'Ganderbal', 'Jammu',
    'Kathua', 'Kishtwar', 'Kulgam', 'Kupwara', 'Poonch', 'Pulwama', 'Rajouri',
    'Ramban', 'Reasi', 'Samba', 'Shopian', 'Srinagar', 'Udhampur'
  ],
  'Ladakh': [
    'Kargil', 'Leh'
  ],
  'Lakshadweep': [
    'Lakshadweep'
  ],
  'Puducherry': [
    'Karaikal', 'Mahe', 'Puducherry', 'Yanam'
  ]
};

/**
 * Curated seed database of major commercial hubs, transport zones, tehsils,
 * cities, and PIN codes across all zones of India.
 */
export const SEED_PLACES = [
  // Delhi NCR
  { state: 'Delhi', district: 'New Delhi', name: 'Connaught Place', type: 'locality', pincode: '110001', lat: 28.6315, lng: 77.2167 },
  { state: 'Delhi', district: 'New Delhi', name: 'Barakhamba Road', type: 'locality', pincode: '110001', lat: 28.6297, lng: 77.2280 },
  { state: 'Delhi', district: 'Central Delhi', name: 'Karol Bagh', type: 'locality', pincode: '110005', lat: 28.6514, lng: 77.1907 },
  { state: 'Delhi', district: 'South Delhi', name: 'Hauz Khas', type: 'locality', pincode: '110016', lat: 28.5494, lng: 77.2001 },
  { state: 'Delhi', district: 'South Delhi', name: 'Saket', type: 'locality', pincode: '110017', lat: 28.5244, lng: 77.2177 },
  { state: 'Delhi', district: 'South West Delhi', name: 'Dwarka Sector 21', type: 'locality', pincode: '110075', lat: 28.5522, lng: 77.0583 },
  { state: 'Delhi', district: 'North West Delhi', name: 'Rohini Sector 10', type: 'locality', pincode: '110085', lat: 28.7166, lng: 77.1147 },
  { state: 'Delhi', district: 'East Delhi', name: 'Laxmi Nagar', type: 'locality', pincode: '110092', lat: 28.6309, lng: 77.2773 },

  // Karnataka
  { state: 'Karnataka', district: 'Bengaluru Urban', name: 'MG Road', type: 'locality', pincode: '560001', lat: 12.9756, lng: 77.6066 },
  { state: 'Karnataka', district: 'Bengaluru Urban', name: 'Indiranagar', type: 'locality', pincode: '560038', lat: 12.9784, lng: 77.6408 },
  { state: 'Karnataka', district: 'Bengaluru Urban', name: 'Koramangala', type: 'locality', pincode: '560034', lat: 12.9352, lng: 77.6245 },
  { state: 'Karnataka', district: 'Bengaluru Urban', name: 'Whitefield', type: 'locality', pincode: '560066', lat: 12.9698, lng: 77.7500 },
  { state: 'Karnataka', district: 'Bengaluru Urban', name: 'Electronic City', type: 'locality', pincode: '560100', lat: 12.8399, lng: 77.6770 },
  { state: 'Karnataka', district: 'Bengaluru Urban', name: 'Peenya Industrial Area', type: 'locality', pincode: '560058', lat: 13.0285, lng: 77.5195 },
  { state: 'Karnataka', district: 'Bengaluru Urban', name: 'HSR Layout', type: 'locality', pincode: '560102', lat: 12.9121, lng: 77.6446 },
  { state: 'Karnataka', district: 'Bengaluru Rural', name: 'Devanahalli (Airport Zone)', type: 'town', pincode: '562110', lat: 13.2483, lng: 77.7127 },
  { state: 'Karnataka', district: 'Mysuru', name: 'Mysuru City Center', type: 'city', pincode: '570001', lat: 12.2958, lng: 76.6394 },
  { state: 'Karnataka', district: 'Dakshina Kannada', name: 'Mangaluru Port', type: 'city', pincode: '575001', lat: 12.9141, lng: 74.8560 },
  { state: 'Karnataka', district: 'Dharwad', name: 'Hubballi Junction', type: 'city', pincode: '580020', lat: 15.3647, lng: 75.1240 },
  { state: 'Karnataka', district: 'Belagavi', name: 'Belagavi Industrial Estate', type: 'city', pincode: '590001', lat: 15.8497, lng: 74.4977 },

  // Maharashtra
  { state: 'Maharashtra', district: 'Mumbai City', name: 'Nariman Point', type: 'locality', pincode: '400021', lat: 18.9256, lng: 72.8242 },
  { state: 'Maharashtra', district: 'Mumbai City', name: 'Fort & CST', type: 'locality', pincode: '400001', lat: 18.9401, lng: 72.8347 },
  { state: 'Maharashtra', district: 'Mumbai Suburban', name: 'Andheri East (MIDC)', type: 'locality', pincode: '400069', lat: 19.1197, lng: 72.8468 },
  { state: 'Maharashtra', district: 'Mumbai Suburban', name: 'Bandra Kurla Complex (BKC)', type: 'locality', pincode: '400051', lat: 19.0662, lng: 72.8687 },
  { state: 'Maharashtra', district: 'Pune', name: 'Hinjawadi IT Park', type: 'locality', pincode: '411057', lat: 18.5913, lng: 73.7389 },
  { state: 'Maharashtra', district: 'Pune', name: 'Shivajinagar', type: 'locality', pincode: '411005', lat: 18.5308, lng: 73.8475 },
  { state: 'Maharashtra', district: 'Thane', name: 'Thane West', type: 'city', pincode: '400601', lat: 19.2183, lng: 72.9781 },
  { state: 'Maharashtra', district: 'Nagpur', name: 'Sitabuldi', type: 'city', pincode: '440012', lat: 21.1458, lng: 79.0882 },
  { state: 'Maharashtra', district: 'Nashik', name: 'Satpur MIDC', type: 'city', pincode: '422007', lat: 19.9975, lng: 73.7898 },

  // Tamil Nadu
  { state: 'Tamil Nadu', district: 'Chennai', name: 'T Nagar', type: 'locality', pincode: '600017', lat: 13.0418, lng: 80.2341 },
  { state: 'Tamil Nadu', district: 'Chennai', name: 'Anna Nagar', type: 'locality', pincode: '600040', lat: 13.0850, lng: 80.2101 },
  { state: 'Tamil Nadu', district: 'Chennai', name: 'Guindy Industrial Estate', type: 'locality', pincode: '600032', lat: 13.0067, lng: 80.2024 },
  { state: 'Tamil Nadu', district: 'Coimbatore', name: 'Gandhipuram', type: 'city', pincode: '641012', lat: 11.0168, lng: 76.9558 },
  { state: 'Tamil Nadu', district: 'Madurai', name: 'Simmakkal', type: 'city', pincode: '625001', lat: 9.9252, lng: 78.1198 },
  { state: 'Tamil Nadu', district: 'Tiruppur', name: 'Tiruppur Textile Hub', type: 'city', pincode: '641601', lat: 11.1085, lng: 77.3411 },

  // Telangana
  { state: 'Telangana', district: 'Hyderabad', name: 'Hitech City', type: 'locality', pincode: '500081', lat: 17.4435, lng: 78.3772 },
  { state: 'Telangana', district: 'Hyderabad', name: 'Banjara Hills', type: 'locality', pincode: '500034', lat: 17.4156, lng: 78.4354 },
  { state: 'Telangana', district: 'Hyderabad', name: 'Secunderabad Station', type: 'locality', pincode: '500003', lat: 17.4399, lng: 78.4983 },
  { state: 'Telangana', district: 'Ranga Reddy', name: 'Gachibowli', type: 'locality', pincode: '500032', lat: 17.4401, lng: 78.3489 },
  { state: 'Telangana', district: 'Warangal', name: 'Hanamkonda', type: 'city', pincode: '506001', lat: 17.9689, lng: 79.5941 },

  // Gujarat
  { state: 'Gujarat', district: 'Ahmedabad', name: 'SG Highway', type: 'locality', pincode: '380054', lat: 23.0535, lng: 72.5085 },
  { state: 'Gujarat', district: 'Ahmedabad', name: 'Maninagar', type: 'locality', pincode: '380008', lat: 22.9984, lng: 72.6074 },
  { state: 'Gujarat', district: 'Surat', name: 'Ring Road Textile Market', type: 'city', pincode: '395002', lat: 21.1702, lng: 72.8311 },
  { state: 'Gujarat', district: 'Vadodara', name: 'Alkapuri', type: 'city', pincode: '390007', lat: 22.3107, lng: 73.1812 },
  { state: 'Gujarat', district: 'Rajkot', name: 'Yagnik Road', type: 'city', pincode: '360001', lat: 22.3039, lng: 70.8022 },

  // Uttar Pradesh
  { state: 'Uttar Pradesh', district: 'Lucknow', name: 'Hazratganj', type: 'locality', pincode: '226001', lat: 26.8500, lng: 80.9500 },
  { state: 'Uttar Pradesh', district: 'Lucknow', name: 'Gomti Nagar', type: 'locality', pincode: '226010', lat: 26.8524, lng: 81.0028 },
  { state: 'Uttar Pradesh', district: 'Gautam Buddha Nagar (Noida)', name: 'Sector 62 Noida', type: 'locality', pincode: '201309', lat: 28.6279, lng: 77.3650 },
  { state: 'Uttar Pradesh', district: 'Gautam Buddha Nagar (Noida)', name: 'Sector 18 Market', type: 'locality', pincode: '201301', lat: 28.5708, lng: 77.3260 },
  { state: 'Uttar Pradesh', district: 'Kanpur Nagar', name: 'Civil Lines Kanpur', type: 'city', pincode: '208001', lat: 26.4670, lng: 80.3500 },
  { state: 'Uttar Pradesh', district: 'Varanasi', name: 'Godowlia Chowk', type: 'city', pincode: '221001', lat: 25.3109, lng: 83.0104 },
  { state: 'Uttar Pradesh', district: 'Prayagraj', name: 'Civil Lines Prayagraj', type: 'city', pincode: '211001', lat: 25.4526, lng: 81.8349 },
  { state: 'Uttar Pradesh', district: 'Agra', name: 'Sanjay Place', type: 'city', pincode: '282002', lat: 27.2023, lng: 78.0059 },

  // West Bengal
  { state: 'West Bengal', district: 'Kolkata', name: 'Park Street', type: 'locality', pincode: '700016', lat: 22.5535, lng: 88.3512 },
  { state: 'West Bengal', district: 'Kolkata', name: 'Salt Lake Sector V', type: 'locality', pincode: '700091', lat: 22.5804, lng: 88.4378 },
  { state: 'West Bengal', district: 'North 24 Parganas', name: 'New Town Action Area I', type: 'locality', pincode: '700156', lat: 22.5867, lng: 88.4754 },
  { state: 'West Bengal', district: 'Howrah', name: 'Howrah Railway Terminus', type: 'city', pincode: '711101', lat: 22.5892, lng: 88.3418 },
  { state: 'West Bengal', district: 'Darjeeling', name: 'Mall Road Darjeeling', type: 'town', pincode: '734101', lat: 27.0410, lng: 88.2663 },

  // Rajasthan
  { state: 'Rajasthan', district: 'Jaipur', name: 'MI Road', type: 'locality', pincode: '302001', lat: 26.9157, lng: 75.8069 },
  { state: 'Rajasthan', district: 'Jaipur', name: 'Mansarovar', type: 'locality', pincode: '302020', lat: 26.8530, lng: 75.7663 },
  { state: 'Rajasthan', district: 'Jodhpur', name: 'Sojati Gate', type: 'city', pincode: '342001', lat: 26.2890, lng: 73.0245 },
  { state: 'Rajasthan', district: 'Udaipur', name: 'City Palace Area', type: 'city', pincode: '313001', lat: 24.5764, lng: 73.6835 },
  { state: 'Rajasthan', district: 'Kota', name: 'Vigyan Nagar', type: 'city', pincode: '324005', lat: 25.1388, lng: 75.8480 },

  // Kerala
  { state: 'Kerala', district: 'Ernakulam', name: 'Marine Drive Kochi', type: 'locality', pincode: '682031', lat: 9.9816, lng: 76.2764 },
  { state: 'Kerala', district: 'Ernakulam', name: 'Kakkanad Infopark', type: 'locality', pincode: '682042', lat: 10.0159, lng: 76.3639 },
  { state: 'Kerala', district: 'Thiruvananthapuram', name: 'Technopark', type: 'locality', pincode: '695581', lat: 8.5581, lng: 76.8816 },
  { state: 'Kerala', district: 'Kozhikode', name: 'SM Street', type: 'city', pincode: '673001', lat: 11.2588, lng: 75.7804 },

  // Madhya Pradesh
  { state: 'Madhya Pradesh', district: 'Indore', name: 'Vijay Nagar', type: 'locality', pincode: '452010', lat: 22.7533, lng: 75.8937 },
  { state: 'Madhya Pradesh', district: 'Bhopal', name: 'MP Nagar Zone 1', type: 'city', pincode: '462011', lat: 23.2332, lng: 77.4343 },
  { state: 'Madhya Pradesh', district: 'Gwalior', name: 'Lashkar', type: 'city', pincode: '474001', lat: 26.2183, lng: 78.1828 },
  { state: 'Madhya Pradesh', district: 'Jabalpur', name: 'Napier Town', type: 'city', pincode: '482001', lat: 23.1815, lng: 79.9864 },

  // Punjab & Chandigarh
  { state: 'Chandigarh', district: 'Chandigarh', name: 'Sector 17 Plaza', type: 'locality', pincode: '160017', lat: 30.7415, lng: 76.7794 },
  { state: 'Punjab', district: 'Amritsar', name: 'Golden Temple Area', type: 'city', pincode: '143001', lat: 31.6200, lng: 74.8765 },
  { state: 'Punjab', district: 'Ludhiana', name: 'Clock Tower / GT Road', type: 'city', pincode: '141008', lat: 30.9010, lng: 75.8573 },
  { state: 'Punjab', district: 'Sahibzada Ajit Singh Nagar (Mohali)', name: 'Phase 7 Mohali', type: 'city', pincode: '160062', lat: 30.7046, lng: 76.7179 },

  // Haryana
  { state: 'Haryana', district: 'Gurugram', name: 'Cyber City DLF Phase 2', type: 'locality', pincode: '122002', lat: 28.4905, lng: 77.0898 },
  { state: 'Haryana', district: 'Gurugram', name: 'Sector 29 Leisure Valley', type: 'locality', pincode: '122001', lat: 28.4682, lng: 77.0637 },
  { state: 'Haryana', district: 'Faridabad', name: 'Sector 15 Faridabad', type: 'city', pincode: '121007', lat: 28.4089, lng: 77.3178 },

  // Bihar
  { state: 'Bihar', district: 'Patna', name: 'Dak Bungalow Crossing', type: 'city', pincode: '800001', lat: 25.6093, lng: 85.1376 },
  { state: 'Bihar', district: 'Gaya', name: 'Bodh Gaya Temple Area', type: 'town', pincode: '824231', lat: 24.6951, lng: 84.9913 },
  { state: 'Bihar', district: 'Muzaffarpur', name: 'Motijheel Market', type: 'city', pincode: '842001', lat: 26.1209, lng: 85.3647 },

  // Odisha
  { state: 'Odisha', district: 'Khordha', name: 'Saheed Nagar Bhubaneswar', type: 'locality', pincode: '751007', lat: 20.2961, lng: 85.8245 },
  { state: 'Odisha', district: 'Cuttack', name: 'Badambadi Bus Terminal', type: 'city', pincode: '753012', lat: 20.4625, lng: 85.8828 },
  { state: 'Odisha', district: 'Puri', name: 'Grand Road Jagannath Temple', type: 'city', pincode: '752001', lat: 19.8135, lng: 85.8312 },

  // Assam & North East
  { state: 'Assam', district: 'Kamrup Metropolitan', name: 'GS Road Guwahati', type: 'city', pincode: '781005', lat: 26.1445, lng: 91.7362 },
  { state: 'Assam', district: 'Dibrugarh', name: 'Graham Bazar', type: 'city', pincode: '786001', lat: 27.4728, lng: 94.9120 },
  { state: 'Meghalaya', district: 'East Khasi Hills', name: 'Police Bazar Shillong', type: 'city', pincode: '793001', lat: 25.5788, lng: 91.8833 },
  { state: 'Tripura', district: 'West Tripura', name: 'Banamalipur Agartala', type: 'city', pincode: '799001', lat: 23.8315, lng: 91.2868 },
  { state: 'Manipur', district: 'Imphal West', name: 'Thangal Bazar Imphal', type: 'city', pincode: '795001', lat: 24.8170, lng: 93.9368 },
  { state: 'Nagaland', district: 'Dimapur', name: 'City Tower Dimapur', type: 'city', pincode: '797112', lat: 25.9090, lng: 93.7270 },
  { state: 'Mizoram', district: 'Aizawl', name: 'Bara Bazar Aizawl', type: 'city', pincode: '796001', lat: 23.7271, lng: 92.7176 },
  { state: 'Arunachal Pradesh', district: 'Papum Pare', name: 'Ganga Market Itanagar', type: 'city', pincode: '791111', lat: 27.0844, lng: 93.6053 },
  { state: 'Sikkim', district: 'Gangtok', name: 'MG Marg Gangtok', type: 'city', pincode: '737101', lat: 27.3389, lng: 88.6065 },

  // Jammu & Kashmir and Ladakh
  { state: 'Jammu and Kashmir', district: 'Srinagar', name: 'Lal Chowk', type: 'city', pincode: '190001', lat: 34.0747, lng: 74.8105 },
  { state: 'Jammu and Kashmir', district: 'Jammu', name: 'Raghunath Bazar', type: 'city', pincode: '180001', lat: 32.7266, lng: 74.8570 },
  { state: 'Ladakh', district: 'Leh', name: 'Main Bazar Leh', type: 'city', pincode: '194101', lat: 34.1642, lng: 77.5848 },

  // Goa & UTs
  { state: 'Goa', district: 'North Goa', name: 'Panaji Market', type: 'city', pincode: '403001', lat: 15.4909, lng: 73.8278 },
  { state: 'Goa', district: 'South Goa', name: 'Margao Municipal Area', type: 'city', pincode: '403601', lat: 15.2832, lng: 73.9862 },
  { state: 'Puducherry', district: 'Puducherry', name: 'White Town Promenade', type: 'locality', pincode: '605001', lat: 11.9338, lng: 79.8358 },
  { state: 'Andaman and Nicobar Islands', district: 'South Andaman', name: 'Aberdeen Bazaar Port Blair', type: 'city', pincode: '744101', lat: 11.6667, lng: 92.7333 }
];
